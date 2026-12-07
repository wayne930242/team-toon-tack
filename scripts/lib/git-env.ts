/** Forge's API credentials are not Git transport auth (helpers, SSH and GIT_* remain available). */
export function gitChildEnv(): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(process.env).filter(
			([name]) => !/^(?:FORGEJO|FORGE)_TOKEN(?:_|$)/i.test(name),
		),
	);
}
