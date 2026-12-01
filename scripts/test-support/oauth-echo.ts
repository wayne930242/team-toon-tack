let issued = 0;
globalThis.fetch = (async (input, init) => {
	if (String(input).includes("/oauth/token")) {
		if (process.env.MOCK_ECHO_FORM) throw new Error(`form: ${init?.body}`);
		return Response.json({
			access_token:
				++issued === 1 ? "fixture-original-token" : "fixture-refreshed-token",
			expires_in: 3600,
		});
	}
	const token = new Headers(init?.headers).get("authorization")?.slice(7);
	if (token === "fixture-original-token")
		return new Response(null, { status: 401 });
	return Response.json({ errors: [{ message: `retry echoed ${token}` }] });
}) as typeof fetch;
