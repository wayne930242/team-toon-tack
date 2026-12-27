export const CLI_TOKEN_VARS = {
	github: [
		"GH_TOKEN",
		"GITHUB_TOKEN",
		"GH_ENTERPRISE_TOKEN",
		"GITHUB_ENTERPRISE_TOKEN",
	],
	gitlab: ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN"],
};
export const ENV_API_KEY = "LINEAR_API_KEY",
	ENV_ACCESS_TOKEN = "LINEAR_ACCESS_TOKEN",
	ENV_CLIENT_SECRET = "LINEAR_CLIENT_SECRET";
export const TRELLO_KEY = "TRELLO_API_KEY",
	TRELLO_TOKEN = "TRELLO_TOKEN";
/** Called after dotenv parsing (which removes the file's surrounding quotes). */
export const bearerValue = (raw?: string) => raw?.trim() ?? "";
export const ITSAPLAN_KEY = "ITSAPLAN_API_KEY";
export const credentialNames = (
	custom?: string,
	linear?: string,
	itsaplan?: string,
) => [
	...Object.values(CLI_TOKEN_VARS).flat(),
	ENV_API_KEY,
	ENV_ACCESS_TOKEN,
	ENV_CLIENT_SECRET,
	TRELLO_KEY,
	TRELLO_TOKEN,
	ITSAPLAN_KEY,
	...(custom ? [custom] : []),
	...(linear ? [linear] : []),
	...(itsaplan ? [itsaplan] : []),
];
