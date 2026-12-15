# Deploying **plato** to AWS

This guide covers production deployment to AWS via SAM, optional CI/CD from a private fork, custom domain setup, and backup procedures.

For a quick local development setup, see the [main README](../README.md#quick-start).

## Prerequisites

- AWS SAM CLI
- An AWS account with permissions for Lambda, DynamoDB, API Gateway, IAM, S3, and SES
- A verified SES sender email/domain. Turn on SES **account-level suppression** for bounces and complaints (Account dashboard → Suppression list); **plato** reads that list before every send and shows admins which addresses bounced (`docs/ARCHITECTURE.md`, Notifications). Both functions' roles get `ses:GetSuppressedDestination`, `ses:ListSuppressedDestinations`, and `ses:DeleteSuppressedDestination` on `Resource: '*'` (those actions can't be scoped to a resource). The list is account-wide, so on a shared account **plato** only ever shows or removes its own users', invites', and wait-list addresses. Without the permissions **plato** fails open and sends as before.
- Amazon Bedrock access, with model access enabled for Anthropic Claude Haiku 5.5 (the `us.anthropic.claude-haiku-5-5` US inference profile routes to us-east-1, us-east-2 and us-west-2; the stack's IAM names all three). Keep `qwen.qwen3-vl-235b-a22b` enabled too, for a rollback.

## 1. SSM parameters

Create these in AWS Systems Manager Parameter Store before deploying. Replace `{stage}` with your stage name (e.g., `prod`, `playground`):

| Parameter | Type | Description |
|-----------|------|-------------|
| `/plato/{stage}/jwt-secret` | SecureString | JWT signing secret: random, at least 32 characters (`openssl rand -base64 32`). The server refuses to start without one (`server/src/lib/jwt-secret.js`) |
| `/plato/{stage}/ses-from-email` | String | Verified SES sender email |
| `/plato/{stage}/app-url` | String | Public URL (for invite/reset links) |
| `/plato/{stage}/origin-verify` | String | **Required.** Secret CloudFront sends as `X-Plato-Origin-Verify`; requests without it get a 403, so the Function URL and API Gateway URL can't be called directly (that skipped the WAF and let callers pick their own IP). Use a long random value (`openssl rand -hex 32`), or `off` for an install without CloudFront. Upgrading: create it before deploying, then add the header to CloudFront (step 3 of CloudFront below). |
| `/plato/{stage}/admin-email` | String | Bootstrap admin email (optional — setup UI handles this) |
| `/plato/{stage}/admin-password` | SecureString | Bootstrap admin password (optional) |

### Stack parameters

| Parameter | Default | Description |
|-----------|---------|-------------|
| `Stage` | `prod` | `prod` or `playground` |
| `SsoEntraTenantId`, `SsoEntraClientId`, `SsoEntraClientSecret`, `SsoEntraDomains` | empty | Microsoft Entra single sign-on. All empty means off. Pass them with `--parameter-overrides` from a private place (CI secrets); never commit values. See [`SSO.md`](SSO.md) |
| `EmailAllowlist` | empty | Comma-separated addresses and `@domain`s that **notification** emails (automations and admin messages) may go to. Empty means anyone on `prod` and **no one** on any other stage, so a staging copy of real users can't be emailed by accident. Invite and password-reset emails aren't affected. Set it with `--parameter-overrides EmailAllowlist=you@example.org,@your-team.org`. For the playground stack, the private deploy fork's workflow must pass it; until it does, playground sends no notification email. |

### Scheduled jobs

Learner emails (#400) need no scheduler resource and no extra deploy
permissions. The first request after 15:00 UTC dispatches the day's
inactivity reminder, and on Mondays the weekly digest (`server/src/lib/schedule.js`;
one container claims each run). Both do nothing until an admin turns them on
in Admin → Notifications → Automations. To run one now:

```bash
aws lambda invoke --function-name <stack>-PlatoApiFunction-<id> --invocation-type Event \
  --cli-binary-format raw-in-base64-out \
  --payload '{"__platoInternal":"platoJob","job":"weekly-digest"}' /dev/null
```

## 2. Configure SAM

Copy the example config and customize it for your AWS account:

```bash
cd server
cp samconfig.toml.example samconfig.toml
# Edit samconfig.toml — set your region, stack name, and AWS profile
```

`samconfig.toml` is gitignored so your local config stays out of version control.

## 3. Deploy manually

```bash
# Build client
cd client && npm ci && npm run build && cd ..

# Build server
cd server && sam build

# Bundle client SPA into Lambda artifacts
cp -r ../client/dist .aws-sam/build/PlatoStreamFunction/client-dist
cp -r ../client/dist .aws-sam/build/PlatoApiFunction/client-dist

# Bundle prompt source files for seeding
mkdir -p .aws-sam/build/PlatoApiFunction/client-content .aws-sam/build/PlatoStreamFunction/client-content
cp -r ../client/prompts .aws-sam/build/PlatoApiFunction/client-content/
cp -r ../client/prompts .aws-sam/build/PlatoStreamFunction/client-content/

# Generate version.json from the latest Beta-RC-* tag
VERSION=$(git describe --tags --abbrev=0 --match='Beta-RC-*' 2>/dev/null || echo 'Beta-RC-0')
echo "{\"version\":\"${VERSION}\"}" > .aws-sam/build/PlatoApiFunction/version.json
cp .aws-sam/build/PlatoApiFunction/version.json .aws-sam/build/PlatoStreamFunction/version.json

# Deploy (default stage is prod)
sam deploy
# Or deploy a specific stage
sam deploy --parameter-overrides Stage=playground --stack-name plato-playground
```

The `Stage` parameter controls DynamoDB table name prefixes and SSM parameter paths. See `server/template.yaml` for the full infrastructure definition.

## 4. Set up CI/CD (recommended)

For production deployments, we recommend automating deploys from a **private fork** via GitHub Actions. This keeps your AWS credentials and deploy config out of the public repo. The flow here uses `repository_dispatch`: pushing to the public repo fires a dispatch event to the private fork, which runs the actual deploy. No manual pushing to the deploy remote, and the deploy workflows never need to exist in the public repo.

**Create a private fork:**

```bash
gh repo fork 1111philo/plato --fork-name my-plato --org my-org --clone=false
gh repo edit my-org/my-plato --visibility private --accept-visibility-change-consequences
```

**Set up OIDC authentication** (no static AWS keys needed):

1. Ensure your AWS account has a GitHub OIDC provider (one-time setup):
   ```bash
   aws iam create-open-id-connect-provider \
     --url https://token.actions.githubusercontent.com \
     --client-id-list sts.amazonaws.com \
     --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1
   ```

2. Create an IAM role that GitHub Actions can assume. The trust policy should allow your private fork repo:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Principal": {
         "Federated": "arn:aws:iam::YOUR_ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com"
       },
       "Action": "sts:AssumeRoleWithWebIdentity",
       "Condition": {
         "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
         "StringLike": { "token.actions.githubusercontent.com:sub": "repo:my-org/my-plato:*" }
       }
     }]
   }
   ```

3. Attach a permissions policy to the role with access to CloudFormation, Lambda, S3, API Gateway, DynamoDB, IAM (for role creation), and SSM (parameter reads).

**Create a dispatch token:** In GitHub, generate a fine-grained personal access token with `contents:write` permission scoped to your private fork. Add it to the **public repo** as a secret named `DEPLOY_DISPATCH_TOKEN`. The public repo's trigger workflow uses this token to fire dispatch events at the private fork.

**The trigger workflow** lives in the public repo at `.github/workflows/trigger-deploy.yml` (already included in this project). On push to `main` or `playground`, it fires a `deploy-prod` or `deploy-playground` `repository_dispatch` event at the private fork with the commit SHA as payload.

**Add a deploy workflow** to your private fork at `.github/workflows/deploy.yml`:

```yaml
name: Deploy to AWS

on:
  repository_dispatch:
    types: [deploy-prod]
  workflow_dispatch:
    inputs:
      ref:
        description: 'Ref on the public repo to deploy (branch / tag / SHA)'
        required: false
        default: 'main'

env:
  SOURCE_REPO: my-org/my-plato-source  # your public repo
  SOURCE_REF: ${{ github.event.client_payload.sha || inputs.ref || 'main' }}

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          repository: ${{ env.SOURCE_REPO }}
          ref: ${{ env.SOURCE_REF }}
      # Match Node to the template's Lambda runtime (sam build requires it)
      - id: runtime
        run: echo "node=$(grep -m1 -oE 'nodejs[0-9]+' server/template.yaml | tr -dc 0-9)" >> "$GITHUB_OUTPUT"
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ steps.runtime.outputs.node }}
      - run: cd server && npm ci && npm test

  deploy:
    needs: test
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v4
        with:
          repository: ${{ env.SOURCE_REPO }}
          ref: ${{ env.SOURCE_REF }}
          fetch-depth: 0  # need history + tags so we can read the latest Beta-RC-* tag
      # Match Node to the template's Lambda runtime (sam build requires it)
      - id: runtime
        run: echo "node=$(grep -m1 -oE 'nodejs[0-9]+' server/template.yaml | tr -dc 0-9)" >> "$GITHUB_OUTPUT"
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ steps.runtime.outputs.node }}
      - uses: aws-actions/setup-sam@v2
        with:
          use-installer: true
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::YOUR_ACCOUNT_ID:role/YOUR_DEPLOY_ROLE
          aws-region: YOUR_REGION
      - run: cd client && npm ci && npm run build
      - run: cd server && sam build
      - run: |
          cp -r client/dist server/.aws-sam/build/PlatoApiFunction/client-dist
          cp -r client/dist server/.aws-sam/build/PlatoStreamFunction/client-dist
      - run: |
          mkdir -p server/.aws-sam/build/PlatoApiFunction/client-content server/.aws-sam/build/PlatoStreamFunction/client-content
          cp -r client/prompts server/.aws-sam/build/PlatoApiFunction/client-content/
          cp -r client/prompts server/.aws-sam/build/PlatoStreamFunction/client-content/
      - name: Generate version.json from latest tag
        run: |
          VERSION=$(git describe --tags --abbrev=0 --match='Beta-RC-*' 2>/dev/null || echo 'Beta-RC-0')
          echo "{\"version\":\"${VERSION}\"}" > server/.aws-sam/build/PlatoApiFunction/version.json
          cp server/.aws-sam/build/PlatoApiFunction/version.json server/.aws-sam/build/PlatoStreamFunction/version.json
      - run: >
          cd server && sam deploy
          --config-env ci
          --stack-name plato
          --region YOUR_REGION
          --s3-bucket YOUR_SAM_S3_BUCKET
          --s3-prefix plato
          --capabilities CAPABILITY_IAM
          --no-confirm-changeset
          --no-fail-on-empty-changeset
          --parameter-overrides Stage=prod
```

Replace `YOUR_ACCOUNT_ID`, `YOUR_DEPLOY_ROLE`, `YOUR_REGION`, `YOUR_SAM_S3_BUCKET`, and `SOURCE_REPO` with your values. The S3 bucket is the one SAM creates on first manual deploy (named `aws-sam-cli-managed-default-samclisourcebucket-*`).

**Pre-deploy backups:** Add a step before `sam deploy` to back up your DynamoDB tables. For example, loop over your table names and call `aws dynamodb create-backup` for each, then prune old backups (keeping the last 5 per table).

**Multiple environments:** For a staging environment (e.g., `playground`), add a second workflow to the private fork that listens on `repository_dispatch` type `deploy-playground` and deploys with `--stack-name plato-playground --parameter-overrides Stage=playground`. Each stage gets its own DynamoDB tables and SSM parameters. The trigger workflow in the public repo already fires `deploy-playground` on push to the `playground` branch.

**Workflow:** Push or merge to the public repo's `main` or `playground` — the trigger workflow fires the dispatch, the private fork's deploy workflow picks it up, checks out the public repo at that SHA, runs tests, and deploys. Tests run first — deploy only happens if they pass. For re-deploying a specific SHA manually, use `workflow_dispatch` on the private fork's deploy workflow with an optional `ref` input.

## Custom domain (optional)

To serve the app from a custom domain:

1. Create a CloudFront distribution with the Lambda Function URL as a **Custom Origin** (HTTPS-only)
2. Set the Origin Request Policy to **AllViewerExceptHostHeader** (required for Lambda Function URLs)
3. Add an origin **custom header** `X-Plato-Origin-Verify` whose value is SSM `/plato/{stage}/origin-verify` (`server/src/middleware/originVerify.js`). Add it to CloudFront *before* deploying a stack that enforces it. To rotate: set SSM to `old,new`, redeploy, switch CloudFront to `new`, then set SSM to `new` and redeploy.
4. Set the default behavior's Cache Policy to **CachingDisabled** (the Lambda handles caching headers)
5. Add a `/assets/*` behavior: Cache Policy **CachingOptimized**, compression on, GET/HEAD, the same **AllViewerExceptHostHeader** origin request policy. Built assets have hashed names and `immutable`, so they need no invalidation; this saves a Lambda call per asset
6. Origin read timeout **60 s** (the default 30 s turns a slow first AI reply into a 504 while Lambda keeps working)
7. Attach a **response headers policy** with security headers to every behavior. Prod and playground share custom policy `plato-security-headers`: Strict-Transport-Security (one year, no subdomains, no preload), `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Content-Security-Policy: frame-ancestors 'self'; base-uri 'self'; object-src 'none'`. The CSP restricts framing, `<base>` and plugins only, not scripts, so it can't break the app; a script policy needs testing first (docs/SECURITY_AND_TESTING.md, Known limitations). Check with `curl -sI https://<host>/`
8. Optional: a WAF web ACL (scope CloudFront, us-east-1) with a rate rule on URI paths starting with `/v1/auth/`, per IP. Size it for a room of learners on one Wi-Fi address (prod uses 10,000 per 5 minutes)
9. Add your domain as a CloudFront alternate domain name and attach an ACM certificate (must be in us-east-1)
10. Point your DNS (CNAME or alias) to the CloudFront distribution domain
11. Set SSM `/plato/{stage}/app-url` to the new URL — invite and password-reset
   email links are built from it, so a stale value sends learners to the old host

The CloudFront distribution and ACM certificate are **not** managed by
`template.yaml`; they're provisioned once by hand and outlive stack updates. SAM
only owns the Lambda Function URL that CloudFront points at.

**Prod today** (`E18E92K4YHSX4B`, plato.courses; applied 2026-11-07): steps 3–6,
with WAF web ACL `plato-prod` (rule `auth-rate-per-ip`, 10,000 requests per IP
per 5 minutes on `/v1/auth/*`, blocked with a 429). Playground
(`E2CS7J98JXT998`) has the defaults (no `/assets/*` behavior, 30 s, no WAF).
Both have the `plato-security-headers` response headers policy (step 7) since
2026-12-10.
Point-in-time recovery is on for prod's tables and off for playground's; it's a
console setting because the deploy role can't manage continuous backups.

**Alarms (prod; created 2026-11-07 with the CLI, not in `template.yaml`).** The
deploy role can't create SNS topics or CloudWatch alarms, so these live outside
the stack. SNS topic `plato-prod-alarms` in us-east-2 (and one of the same name
in us-east-1, for CloudFront metrics) emails **b3b@uic.edu**. Every alarm also
notifies on recovery (OK), and missing data counts as OK.

| Alarm | Fires when |
|---|---|
| `plato-prod-lambda-stream-errors` / `-api-errors` | 10+ errors in 5 minutes |
| `plato-prod-lambda-stream-throttles` / `-api-throttles` | any throttled invocation in 5 minutes |
| `plato-prod-lambda-stream-duration-p99` | p99 duration over 100 s (timeout 120 s) for 10 minutes |
| `plato-prod-bedrock-haiku-invocationthrottles` / `-invocationservererrors` | 5+ for `us.anthropic.claude-haiku-5-5` in 5 minutes (**plato**'s model since 2026-12-07; its metrics are recorded in us-east-2) |
| `plato-prod-bedrock-invocationthrottles` / `-invocationservererrors` | 5+ for `qwen.qwen3-vl-235b-a22b` in 5 minutes (kept while Qwen is the rollback; quiet otherwise) |
| `plato-prod-dynamodb-throttles` | any read or write throttle event on any of the five tables |
| `plato-prod-ses-bounce-rate` / `-complaint-rate` | account bounce rate over 5% / complaint rate over 0.1% |
| `plato-prod-cloudfront-5xx` (us-east-1) | 5xx rate over 5% for 10 minutes on plato.courses |

Lambda function names change if the functions are ever replaced; update the
two Lambda alarms' dimensions then. Moving these into `template.yaml` needs
`sns:*` and `cloudwatch:PutMetricAlarm` / `DeleteAlarms` on the deploy role.

### Renaming a live domain

To move an already-live deployment to a new hostname without breaking sessions,
keep both hostnames on one distribution rather than cutting over:

1. Request an ACM cert in **us-east-1** covering the new domain *and* the old one
   (`--subject-alternative-names`), then add the DNS validation CNAMEs
2. Add the new hostname to the existing distribution's aliases (keep the old
   one) and swap in the new cert
3. Point the new hostname's DNS at the distribution. For an apex domain on a
   non-Route53 registrar, use an `ALIAS`/`CNAME`-flattening record — a bare
   `CNAME` at the apex is invalid
4. Update SSM `app-url` and redeploy so emails carry the new links
5. Leave the old alias in place until traffic drains, then retire it (below)

Reverse steps 3–4 to roll back; no stack update is involved.

### Retiring the old hostname

Once traffic has drained, redirect the old hostname instead of letting it go
dark — old bookmarks and already-sent invite emails still point at it.

1. Drop the old alias from the distribution and swap in a cert covering only the
   current hostname. **Do this first:** CloudFront won't release the alias while
   it's attached, and a cert with a SAN whose DNS no longer exists will
   eventually fail renewal
2. Delete the old hostname's `CNAME` *and* its now-orphaned ACM validation record
3. Add registrar-level URL forwarding for the old hostname — on Porkbun, a
   `permanent` (301) forward with `includePath: yes` and `wildcard: yes`, which
   preserves path *and* query string so `/signup?token=…` links still work

Registrar forwarding is the right tool here rather than a CloudFront Function:
the origin request policy is `AllViewerExceptHostHeader`, so the app never sees
which hostname a request arrived on and *cannot* redirect by host itself. A
viewer-request function could, but it would run on every request to the
distribution — including the SSE streaming path — to serve a dead hostname.

**CAA gotcha:** don't include a hostname that `CNAME`s to a third-party host
(GitHub Pages, Netlify, …) in the cert request. CAA lookup follows the `CNAME`,
and those hosts publish CAA records authorizing only their own CAs — so ACM
can't issue and the *whole cert* lands in `FAILED`, even if the other domains
validated. Point the hostname at CloudFront first, or leave it off the cert. An
apex using a flattened `ALIAS` is unaffected (no `CNAME` chain to follow).

### Marketing redirects

The prod app answers on `plato.courses`, whose marketing content lives on the
separate `ai-leaders.org` site. Paths that belong to marketing rather than the
app are redirected in `server/src/routes/app.js` (`MARKETING_REDIRECTS`) —
registered *before* the SPA catch-all, which would otherwise render the app
shell for them. They're 302s, not 301s: a permanent redirect gets cached in
learners' browsers and is effectively irreversible.

They live in the app rather than in a CloudFront Function on purpose. A
viewer-request function runs on **every** request to the distribution — whose
origin is the SSE streaming Lambda — so it would add an edge hop to every
learner's chat stream to serve two marketing URLs. Keeping them in the app also
means they're version-controlled, unit-tested, and behave the same locally and
on playground, instead of being console-only config that exists in prod alone.

## Backups

Production DynamoDB tables are protected by three backup layers:

- **Point-in-Time Recovery (PITR)** — enabled on all 5 prod tables, allowing restore to any second in the last 35 days. Handles accidental deletes, data corruption, or bugs discovered after the fact.
- **Pre-deploy snapshots** — the CI/CD deploy workflow automatically creates on-demand backups of all prod tables before each deploy. Old backups are pruned to keep the last 5 per table. These provide named restore points tied to specific deploys.
- **Scheduled backups (AWS Backup, set up 2026-11-09)** — plan `plato-prod-tables` backs up all five prod tables into vault `plato-prod` (us-east-2) **daily at 08:00 UTC, kept 35 days**, and **weekly on Sunday at 09:00 UTC, kept one year**, whether or not anything deploys. It uses the account's `AWSBackupDefaultServiceRole`. Failed or expired backup jobs (and completed restores) email b3b@uic.edu through SNS topic `plato-prod-alarms`. A full set is about 383 MB (sync-data is nearly all of it), so the retained copies cost roughly $3–4 a month. Created with the CLI, not in `template.yaml` (the deploy role can't manage AWS Backup). First run verified by hand: all five tables backed up in about 3 minutes.

To check the scheduled backups:

```bash
aws backup list-recovery-points-by-backup-vault --region us-east-2 --backup-vault-name plato-prod \
  --query 'RecoveryPoints[].[ResourceArn,Status,CreationDate]' --output table
```

To restore one: AWS Console → AWS Backup → Backup vaults → `plato-prod` → pick the recovery point → Restore (to a new table name), or `aws backup start-restore-job`.

To restore from a pre-deploy snapshot, use the AWS Console (DynamoDB > Backups) or the CLI:

```bash
aws dynamodb restore-table-from-backup \
  --target-table-name plato-users-restored \
  --backup-arn arn:aws:dynamodb:us-east-2:ACCOUNT:table/plato-users/backup/BACKUP_ID
```

To restore from PITR:

```bash
aws dynamodb restore-table-to-point-in-time \
  --source-table-name plato-users \
  --target-table-name plato-users-restored \
  --restore-date-time 2026-04-01T12:00:00Z
```

In both cases, DynamoDB restores to a new table — rename or swap as needed.
