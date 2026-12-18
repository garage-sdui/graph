// Each team's subgraph gets the short token the edge made for it, and nothing else. It works for any subgraph
// name, so a new team needs no change here. The platform subgraph is handled by router.yaml.
fn subgraph_service(service, subgraph) {
    if subgraph == "platform" {
        return;
    }
    let header = `x-garage-token-${subgraph}`;
    service.map_request(|request| {
        if header in request.headers {
            request.subgraph.headers["authorization"] = `Bearer ${request.headers[header]}`;
        } else {
            throw #{ status: 200, body: #{ errors: [ #{ message: "A service is not available right now. Try again in a moment.", extensions: #{ code: "UNAVAILABLE", service: subgraph } } ] } };
        }
    });
}
