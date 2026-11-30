/** Linear plugin installation help. */
export function showPluginInstallInstructions(): void {
	console.log("\n🤖 Claude Code Plugin:");
	console.log(
		"┌─────────────────────────────────────────────────────────────┐",
	);
	console.log("│  Install team-toon-tack plugin in Claude Code:             │");
	console.log(
		"├─────────────────────────────────────────────────────────────┤",
	);
	console.log(
		"│                                                             │",
	);
	console.log(
		"│  1. Add marketplace:                                        │",
	);
	console.log(
		"│     /plugin marketplace add wayne930242/team-toon-tack      │",
	);
	console.log(
		"│                                                             │",
	);
	console.log(
		"│  2. Install plugin:                                         │",
	);
	console.log(
		"│     /plugin install team-toon-tack@wayne930242              │",
	);
	console.log(
		"│                                                             │",
	);
	console.log(
		"│  Available commands after install:                          │",
	);
	console.log(
		"│     /ttt:sync        - Sync Linear issues                   │",
	);
	console.log(
		"│     /ttt:work-on     - Claim ticket(s) and work on them     │",
	);
	console.log(
		"│     /ttt:done        - Complete current task                │",
	);
	console.log(
		"│     /ttt:status      - Show/modify task status              │",
	);
	console.log(
		"│     /ttt:show        - Show/search issues                   │",
	);
	console.log(
		"│                                                             │",
	);
	console.log(
		"└─────────────────────────────────────────────────────────────┘",
	);
}
