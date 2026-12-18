# graph

What sits in front of every team's subgraph.

| App | What it does |
|---|---|
| `gateway` | The one public door: size, token, rate and depth limits, per-team tokens, trace, error rewriting. Reads the combined graph, hands queries to the Router |
| `router` (config only) | Apollo Router, with this repo's `router.yaml` and Rhai scripts baked into an image. Elastic License v2; no Apollo account is used |
| `subgraphs` | The **subgraph registry**: which subgraphs make up the graph, the composition, and the checks before a schema changes |
| `identity-stub` | Stands in for the company's identity provider: sign-in for made-up people, per-subgraph tokens, team tokens |
| `flags` | Feature flags (OFREP) with a small admin page |

```
pnpm install
pnpm run check            # build and test
npm run image             # builds localhost:5001/garage/graph:dev and /router:dev, and pushes them
```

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
