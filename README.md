# graph

What sits in front of every team's subgraph.

| App | What it does |
|---|---|
| `gateway` | The one public door: size, token, rate and depth limits, per-team tokens, trace, error rewriting, queries sent by their hash (see below). Reads the combined graph, hands queries to the Router |
| `router` (config only) | Apollo Router, with this repo's `router.yaml` and Rhai scripts baked into an image. Elastic License v2; no Apollo account is used |
| `subgraphs` | The **subgraph registry**: which subgraphs make up the graph, the composition, and the checks before a schema changes |
| `identity-stub` | Stands in for the company's identity provider: sign-in for made-up people, per-subgraph tokens, team tokens |
| `flags` | Feature flags (OFREP) with a small admin page |

```
pnpm install
pnpm run check            # build and test
npm run image             # builds localhost:5001/garage/graph:dev and /router:dev, and pushes them
```

## Queries by their hash

An app may send the SHA-256 of a query in `extensions.persistedQuery` (`{ "version": 1, "sha256Hash": "…" }`) instead
of its text, the way Apollo's clients do. The gateway answers `PERSISTED_QUERY_NOT_FOUND` if it has not seen the
query; the app sends the text once more with the hash, and from then on the hash alone is enough. This keeps each
call small, which matters most on a phone's network. What the gateway does with it:

- the text must hash to the hash sent (`PERSISTED_QUERY_HASH_MISMATCH`, 400), so nothing can be filed under
  another query's hash;
- a query is kept only after it has parsed and passed the size limits, and only while the person's token is good;
- the store is in memory, in each gateway, up to `PERSISTED_QUERY_CACHE_BYTES` (8 MB), and forgets the query used
  longest ago; another replica, or a restart, only costs the app one more round trip;
- the router is always sent the plain query as a POST, so its own limits and checks are unchanged.

It is not a safelist: any query that passes the checks can be filed. The client side is `sendPersisted` in
`@garage/screen-schema`, used by the website and the phone app.

## The subgraph registry

`PUT /registry/graph/:name` is what `garage publish` calls. In order, it refuses a schema that:

1. is for a subgraph the team does not own (`403`), or uses `@override` (only the platform team may);
2. does not join the other subgraphs (composition);
3. removes something the apps could ask for (the graph only grows; mark a field `@deprecated` first);
4. would break a screen version that can still be shown. The screen service owns the screens, so the registry
   asks it (`POST /internal/graph-impact`, with a platform token). If it cannot be asked, nothing is published.

`POST /registry/graph/:name/check` runs the same checks and writes nothing: it is what a domain repo's CI runs.
`GET /supergraph.graphql` is read by the gateway; `GET /public.graphql` by the screen service.

Data: DynamoDB table `garage-graph` (one document per subgraph, with its history).
