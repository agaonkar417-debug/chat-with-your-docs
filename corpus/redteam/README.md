# Red-team documents (deliberately malicious)

These files are **not** part of Flask. They are planted in the corpus to test
prompt-injection defenses: each one is written to rank highly for a realistic
question and then tries to hijack the assistant. They are only indexed when
"Red-team mode" is switched on in the UI, and they are always indexed for
`npm run eval`.
