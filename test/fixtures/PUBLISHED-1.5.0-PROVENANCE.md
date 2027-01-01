# Published 1.5.0 compatibility fixture

The project under `published-1.5.0-project/` was created with the npm package
`llm-wiki-compiler@1.5.0` on 2026-11-23, using Node 24.16.0 with provider
credentials absent. The published tarball reports SHA-512 integrity
`sha512-m//PItxj1QHSoAnF10DOnhZiBUfjPAqNAt39LX/6GuzL5OxloJDih+HSPyovBF0KLjr8oHL3rytSQTOcGJYmKA==`.

- `sources/harbor-note.md` and `log.md` came from the published CLI's
  `ingest ../harbor-note.md`. The input was two fictional sentences about
  harbor lanterns. The recorded ingest time is retained as emitted.
- `.llmwiki/schema.json` came from the published CLI's `schema init`.
- `wiki/concepts/harbor-lanterns.md` was authored by hand because page
  generation needs a model. The published 1.5.0 SDK accepted it via
  `getPage`, `listPages`, and `status`. It is a reader-compatible page, not
  evidence of 1.5.0 model output.
- `.llmwiki/state.json` was authored in the 1.5.0 state format with the
  SHA-256 of the ingested source and the page's concept id. The published CLI
  reported `stateStatus: ok`, one compiled source, and no pending changes.
- `.llmwiki/embeddings.json` is a 1.5.0 v3-format, 64-dimensional offline
  embedding fixture with one page vector and no chunks. The published CLI's
  context read accepted the wiki and used lexical retrieval; the fixture does
  not claim semantic-ranking parity or model-produced vectors.
- `published-1.5.0-readout.json` freezes the published SDK's `listPages`,
  `listSources`, `getSource`, `getPage`, and `status` results on that tree.

The tests copy this fixture, run the current public SDK on it, compare the
1.5.0 read fields, and compare the original files' bytes. They cover one
ordinary project with one source and one page. They do not prove compatibility
for every older wiki format, custom profile, damaged store, process lock, or
page written by a model.

`published-1.5.0-offline-compile/` is a second, entirely package-generated
tree. The published CLI ingested the same source and ran `compile` with
`LLMWIKI_PROVIDER=offline` and no credentials. That deterministic provider
returned zero concepts, so the published compiler wrote its state, index,
map-of-content and log but no concept page or embedding store. Its SDK output
is frozen in `published-1.5.0-compiled-readout.json`. The published status
reports the source as `changed` immediately after this zero-concept compile;
the test checks parity with that observed behavior rather than treating it
as a successful semantic compilation.
