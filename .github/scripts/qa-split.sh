#!/usr/bin/env bash
# qa-split.yml's step: turn a QA report's Bug / Feature request answers into
# drafts (qa-split.mjs), then act on each draft by MODE:
#   comment  one comment on the QA report with a prefilled New issue link
#   create   open the draft as an issue (type Bug/Feature, label from-qa)
#            and comment on the QA report with its number
# A <!-- qa-split:<kind> --> marker in the QA report's comments means that
# kind was already handled, so a re-label or an edit never drafts it twice.
# Issue text reaches this script only through environment variables and
# JSON files, never interpolated into a command.
set -euo pipefail

case "${MODE:-}" in comment|create) ;; *) echo "QA_SPLIT_MODE is '${MODE:-}': nothing to do."; exit 0 ;; esac

node .github/scripts/qa-split.mjs > drafts.json
count=$(jq length drafts.json)
if [ "$count" -eq 0 ]; then
  echo "No bug or feature request on this QA report."
  exit 0
fi

handled=$(gh api "repos/$REPO/issues/$NUMBER/comments" --paginate --jq '.[].body' | grep -o '<!-- qa-split:[a-z]* -->' || true)

for i in $(seq 0 $((count - 1))); do
  kind=$(jq -r ".[$i].kind" drafts.json)
  label=$(jq -r ".[$i].label" drafts.json)
  if grep -q "qa-split:$kind -->" <<<"$handled"; then
    echo "The $label on #$NUMBER was already handled."
    continue
  fi
  if [ "$MODE" = create ]; then
    gh label create from-qa --repo "$REPO" --color C5DEF5 --description "Drafted from a QA report" 2>/dev/null || true
    jq ".[$i] | {title, body, type, labels}" drafts.json > request.json
    # `type` needs the organization's issue types; without them, open it untyped.
    if ! new=$(gh api "repos/$REPO/issues" --method POST --input request.json --jq .number 2>/dev/null); then
      jq 'del(.type)' request.json > request-untyped.json
      new=$(gh api "repos/$REPO/issues" --method POST --input request-untyped.json --jq .number)
    fi
    note="Drafted a $label from this QA report: #$new. Check it before it's triaged."
  else
    link=$(jq -r ".[$i].prefillUrl" drafts.json)
    note="This QA report includes a $label. [Open it as its own $label]($link) (prefilled), check it, then click Create."
  fi
  printf '<!-- qa-split:%s -->\n%s\n' "$kind" "$note" > note.md
  gh issue comment "$NUMBER" --repo "$REPO" --body-file note.md
done
