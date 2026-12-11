---
description: Plane Cloud work items, completion modes, signed handoffs and link privacy.
---

# Plane Cloud work items

Use the workspace slug and the full item id, for example `ENG-42`.
`ttt capabilities --toon` reports the configured Plane project without connecting to Plane.

```bash
ttt init --source plane --workspace acme --team ENG -y
ttt sync
ttt show --query 'redirect loop'
ttt pickup ENG-42 --toon
```

`PLANE_API_KEY` comes from the environment or the workspace's personal `.env`, never a command flag.
Use the token holder's email for `current_user` when posting a handoff or declaration: selecting another `--user` lets you filter their tickets, not sign for them.
Do not treat edited Plane comments as evidence.

A claim moves one state and reads it back; it does not assign the ticket.
If it moved on or another assignee holds it, refresh with `ttt sync ENG-42` rather than overwriting it.
There is no `handoff --release` for Plane.

For parents, the token holder must be an effective workspace owner or admin with unconditional `workitem:view` in every active project; grants must not hide projects or work items from the token.
If ttt cannot verify the child listing, it leaves the parent where it is.
`upstream_strict` can move the child to testing instead.

Only cite bare HTTPS origins or queryless, fragmentless paths on `github.com`, `gitlab.com`, or `app.plane.so` inside a handoff or declaration.
An image listed on a ticket is not necessarily downloaded: third-party sources are never fetched.
Treat URL queries retained by `plane_trusted_hosts` as potentially credential-bearing; never copy them into shared settings or evidence.
