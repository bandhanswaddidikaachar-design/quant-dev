"""Build the QuantGit GitHub-parity ledger as markdown.

Usage: python build_ledger.py OUT.md [STATUS_OVERRIDES.json]
Rows below are 'area|feature|our route|status|fix|value|gap'.
  status: done (shipped by us) | parity (Gitea already matches) | partial | missing | verify
  fix:    template | css | ini | fork (not possible without a Go fork) | infra (needs more VM or
          an external service) | owner (needs an owner decision or credential) | - (nothing to do)
  value:  H | M | L
Overrides JSON maps a row id (e.g. "R07") to {"status": "done", "round": 2}.
The '## Round log' section of an existing OUT file is preserved.
Prints only summary counts.
"""
import collections
import json
import os
import sys

REFS = {
    "A": "47b632f3-f178-479e-9669-9e1c7b6f52e1, 65a03958-cfc2-4042-b1e2-9f26dfb556db, f41e07c5-d3e2-4f47-897c-37ab008d8c28, fbd5b62f-bb9a-491d-8746-39435f1272ce",
    "G": "f24ad9b8-f897-43b6-8e63-e6429fae5c01, fa8b547e-037b-4736-b01e-32a4ab584e1d",
    "R": "f24ad9b8-f897-43b6-8e63-e6429fae5c01, f00b71f4-14fb-4f68-9533-768b047a117d, ef5f577b-b53c-41f2-87ef-5576fff0db4c",
    "C": "f00b71f4-14fb-4f68-9533-768b047a117d, e7263071-5d8e-4966-a66e-34d0d9c63c9a",
    "I": "fa8b547e-037b-4736-b01e-32a4ab584e1d, f51b36bd-2708-42e4-bf86-c4ab39b2afae, f5075409-2a26-4643-8924-8f51c56bef9c",
    "P": "f187fa83-44e8-4edb-bcb5-1c49f24cae9f, e9bad011-d5c5-4e8d-b56f-4fba2ffde691, e9257ad1-f3cb-404d-9960-4b0011d5b21b",
    "S": "fef4dc2b-3a98-4373-9297-a2b9e24c1a3a, f33c072d-07fb-4e8b-8198-2e07c436e914, dea4b3d2-b372-4d16-85d0-d53703c24d62",
    "O": "d8e05b16-6d45-4182-943f-6551971e10fe",
    "M": "f5656ea2-d170-4746-8253-47dfa25489dd, eebca7c3-bd55-4967-89c3-e553cebc2ef6, ec7e6892-d03c-47d8-b8ed-a2af58595f8c, e00859b7-54fa-4e2f-aaf4-d5a47e5ed2dc, d9daf506-763b-497c-a9f4-af14e23ea690",
}

AREAS = {
    "A": "Auth and sign-in", "G": "Global shell and design system", "D": "Dashboard",
    "R": "Repository home", "C": "Code browser and file view", "K": "Commits and compare",
    "B": "Branches and tags", "L": "Releases", "I": "Issues, labels, milestones",
    "P": "Pull requests and review", "X": "Actions and CI", "W": "Projects, wiki, discussions",
    "N": "Insights", "Y": "Security features", "T": "Repository settings", "S": "User settings",
    "U": "Profile", "O": "Organizations", "F": "Notifications", "E": "Search and explore",
    "Q": "New repo, import, packages", "M": "Mobile (GitHub iOS and 375px web)",
    "V": "API, git transport, ops",
}

ROWS = r"""
A|Narrow centered sign-in column|/user/login|done|css|H|r1 shipped 340px column
A|Logo above sign-in form|/user/login|done|template|H|r1 shipped
A|"Sign in to QuantGit" heading|/user/login|done|template|H|r1 shipped
A|Passkey sign-in button|/user/login|done|ini|H|ENABLE_PASSKEY_AUTHENTICATION, verified by smoke test
A|Green primary sign-in button|/user/login|done|css|M|r1 shipped
A|Forgot password link works by email|/user/forgot_password|partial|owner|H|mailer off: page says contact admin; needs SMTP
A|Password reset email|/user/recover_account|missing|owner|H|needs QuantMail SMTP
A|Create account path|/user/login|done|template|M|invite-only note instead of sign-up (decision)
A|Sign in with GitHub|/user/oauth2/github|missing|owner|M|needs GitHub OAuth app approval
A|Sign in with Google|/user/oauth2/google|missing|owner|L|needs Google OAuth client
A|2FA code prompt styled like sign-in|/user/two_factor|partial|css|H|default segment layout
A|Recovery code prompt styled|/user/two_factor_scratch|partial|css|M|default segment layout
A|Passkey prompt styled|/user/webauthn|partial|css|H|default segment layout
A|Forgot password page styled|/user/forgot_password|partial|css|M|default segment layout
A|Reset password page styled|/user/recover_account|partial|css|M|default segment layout
A|Change-password-on-first-login page styled|/user/settings/change_password|partial|css|L|default layout
A|Device verification email for new devices|-|missing|fork|L|not in Gitea
A|Sudo mode re-auth for sensitive actions|-|missing|fork|M|not in Gitea
A|Sessions list with revoke|-|missing|fork|M|not in Gitea
A|Account security log|-|missing|fork|M|not in Gitea
A|Login brute-force lockout|/user/login|missing|infra|H|needs Cloudflare rate-limit rule (client IPs hidden from Gitea)
A|Remember-me session|/user/login|parity|-|L|LOGIN_REMEMBER_DAYS=30
A|Account switcher|-|missing|fork|L|not in Gitea
A|Email verification|-|missing|owner|L|needs mailer; invite-only lowers need
A|Password rules hint on change form|/user/settings/account|partial|template|L|no inline policy text
A|Breached-password check|-|missing|infra|M|PASSWORD_CHECK_PWN blocked by OFFLINE_MODE
A|Site-wide 2FA enforcement|-|verify|ini|M|check [security] TWO_FACTOR_AUTH support in 28.4; owner decision
A|Downloadable set of recovery codes|/user/settings/security|partial|fork|L|Gitea issues one scratch token
A|Passkey upgrade prompt after password sign-in|-|missing|fork|L|not in Gitea
A|Terms and Privacy links on sign-in|/user/login|missing|template|M|footer links absent
A|Contact link on sign-in|/user/login|missing|template|L|footer links absent
G|Header with logo and owner/repo breadcrumb|all pages|partial|css|H|Gitea navbar layout and colors differ
G|Header search box "Type / to search"|all pages|missing|template|H|no global search box in navbar
G|"/" shortcut focuses search|all pages|missing|template|M|needs small inline script
G|"+" create menu (repo, import, org)|all pages|parity|-|M|Gitea has create dropdown
G|Issues and PR icon buttons in header|all pages|partial|css|M|text links instead of icon buttons
G|Notifications inbox icon with unread dot|all pages|parity|-|M|Gitea has bell with count
G|Avatar menu (profile, repos, stars, settings, sign out)|all pages|parity|-|M|present
G|Left hamburger drawer|all pages|missing|template|L|no drawer
G|Header collapse at 375px|all pages|partial|css|H|mobile menu crowded
G|Light, dark and auto themes|all pages|done|css|H|r1 shipped gitea-auto with Primer variables
G|Primer color tokens|all pages|done|css|H|r1 shipped
G|Primer typography (system stack, 14px, weights)|all pages|partial|css|M|font sizes and weights differ
G|Primer button shape (6px radius, 32px height, border)|all pages|partial|css|H|Fomantic buttons differ
G|Rounded label pills|all pages|partial|css|M|square-ish labels
G|Gray counter badges|all pages|partial|css|M|style differs
G|Flash banner style|all pages|partial|css|M|Fomantic message style
G|Footer links (Terms, Privacy, Security, Status, Docs, Contact, API)|all pages|partial|template|H|only Gitea footer
G|Upstream license credit in footer|all pages|parity|-|L|"Powered by Gitea" kept (MIT credit)
G|Favicon and app icons|all pages|done|template|M|r1 shipped
G|Page titles owner/repo|all pages|parity|-|L|present
G|Keyboard shortcuts help dialog|all pages|missing|template|L|possible with custom JS, low value
G|Command palette|-|missing|fork|L|not in Gitea
G|Copilot chat|-|missing|fork|L|not possible
G|Skip-to-content link|all pages|missing|template|L|a11y
G|Primer focus ring|all pages|partial|css|M|focus outline differs
G|Branded 404 page|404|partial|template|M|default Gitea 404
G|Branded 500 page|500|partial|template|L|default Gitea 500
G|Status page link|all pages|missing|infra|L|no status page
D|Signed-in home activity feed|/|partial|css|M|feed styling differs
D|Repository list with filter on dashboard|/|parity|-|M|present on right side
D|Create repository CTA on dashboard|/|parity|-|M|present
D|"For you" recommendations|-|missing|fork|L|not in Gitea
D|Context switcher personal/org|/|parity|-|L|present
D|Empty dashboard onboarding|/|partial|template|M|bare empty state
D|Changelog / docs links card|/|missing|template|L|could add static card
R|Owner/repo title with Private badge|/{o}/{r}|partial|css|H|badge style differs
R|Watch, Fork, Star buttons with counts|/{o}/{r}|partial|css|H|button group style differs
R|Repo tabs (Code, Issues, PRs, Actions, Projects, Wiki, Insights, Settings)|/{o}/{r}|partial|css|H|tab style differs
R|Tab counters|/{o}/{r}|parity|-|M|present
R|Active tab orange underline|/{o}/{r}|partial|css|H|Gitea uses top-border tabs
R|Branch selector dropdown|/{o}/{r}|partial|css|M|style differs
R|Branch and tag counts|/{o}/{r}|parity|-|M|present
R|Go to file|/{o}/{r}|parity|-|M|present
R|Add file dropdown|/{o}/{r}|parity|-|M|present
R|Green Code dropdown with HTTPS URL and copy|/{o}/{r}|partial|css|H|clone panel not green
R|SSH clone tab|/{o}/{r}|missing|infra|M|DISABLE_SSH; Cloudflare proxies HTTP only
R|GitHub CLI clone tab|-|missing|fork|L|no CLI equivalent
R|Download ZIP|/{o}/{r}|parity|-|M|present
R|Open with desktop app|-|missing|fork|L|no desktop client
R|Latest commit bar with History link|/{o}/{r}|partial|css|M|layout differs
R|File table: name, last commit, date|/{o}/{r}|partial|css|H|row height and borders differ
R|Folder and file icons|/{o}/{r}|parity|-|L|present
R|README box with header and edit pencil|/{o}/{r}|partial|css|H|header style differs
R|About sidebar: description, website, topics|/{o}/{r}|partial|css|M|sidebar style differs
R|License shown in About|/{o}/{r}|verify|-|L|check license detection in 28.4
R|Stars, watchers, forks in About|/{o}/{r}|partial|template|L|counts only in header
R|Releases card in sidebar|/{o}/{r}|verify|-|L|check 28.4 sidebar
R|Packages card in sidebar|/{o}/{r}|missing|template|L|no card
R|Languages bar|/{o}/{r}|partial|css|M|present, style differs
R|Contributors avatars in sidebar|-|missing|fork|L|not in Gitea
R|Topic pills|/{o}/{r}|partial|css|M|style differs
R|Edit repo details gear|/{o}/{r}|parity|-|L|present
R|Empty repo quick setup|/{o}/{r}|partial|css|M|layout differs
R|Pin repos to profile|/{u}|verify|-|L|check 28.4 pinned repos
R|File tree side panel|/{o}/{r}/src|parity|-|M|present
R|Archived repo banner|/{o}/{r}|parity|-|L|present
R|"forked from" line|/{o}/{r}|parity|-|L|present
R|Use this template|/{o}/{r}|parity|-|L|present
R|Sponsor button|-|missing|fork|L|not in Gitea
R|Social preview image|-|missing|fork|L|not in Gitea
R|Repo home at 375px|/{o}/{r}|partial|css|H|table and sidebar crowded
C|File header breadcrumb with copy path|/src/...|partial|css|M|style differs
C|Raw, copy, download buttons|/src/...|parity|-|M|present
C|Line numbers with anchors|/src/...|parity|-|M|present
C|Line range highlight|/src/...|parity|-|L|present
C|Blame view|/blame/...|partial|css|M|style differs
C|Blame ignore-revs file|/blame/...|parity|-|L|present
C|Code symbols panel|-|missing|fork|L|not in Gitea
C|Primer syntax colors|/src/...|partial|css|M|Chroma palette differs
C|GitHub markdown styling|/src/...|partial|css|H|spacing, headings, tables differ
C|Markdown alerts|/src/...|parity|-|L|present
C|Mermaid diagrams|/src/...|parity|-|L|present
C|Math rendering|/src/...|parity|-|L|present
C|CSV table view|/src/...|parity|-|L|present
C|PDF and image viewers|/src/...|parity|-|L|present
C|Edit file in browser|/_edit/...|parity|-|M|present
C|Editor preview tab|/_edit/...|parity|-|L|present
C|Commit dialog (direct or new branch)|/_edit/...|partial|css|M|form style differs
C|Upload files dropzone|/_upload/...|parity|-|M|present
C|In-repo code search|/{o}/{r}/search|verify|ini|H|check git-grep fallback vs REPO_INDEXER_ENABLED
C|Cross-repo code search|/explore/code|missing|ini|M|needs indexer; RAM risk on 1GB
C|Fuzzy file finder (t)|/find/...|parity|-|M|present
C|File history|/commits/.../path|parity|-|M|present
C|Permalink shortcut (y)|/src/...|missing|template|L|small script
C|LFS file rendering|/src/...|parity|-|L|present
C|Submodule links|/src/...|parity|-|L|present
C|Large file view-raw fallback|/src/...|parity|-|L|present
C|Horizontal scroll for wide code on mobile|/src/...|partial|css|M|overflow at 375px
K|Commits grouped by date|/commits/...|partial|template|M|flat table
K|Avatar, author and verified badge|/commits/...|parity|-|M|present
K|Copy SHA button|/commits/...|parity|-|L|present
K|Browse files at commit|/commits/...|parity|-|L|present
K|Commit diff styling|/commit/{sha}|partial|css|H|diff colors and headers differ
K|Split and unified diff toggle|/commit/{sha}|parity|-|M|present
K|Signature verification|/commit/{sha}|parity|-|M|present
K|Commit status check icons|/commits/...|parity|-|M|present
K|Filter commits by author|/commits/...|partial|fork|L|search only
K|Compare view|/compare|partial|css|M|style differs
K|Cherry-pick and revert from web|/commit/{sha}|parity|-|L|present
B|Branches page with default, active, stale groups|/branches|partial|fork|L|single list
B|Ahead/behind counts|/branches|parity|-|M|present
B|Create branch in UI|/branches|parity|-|M|present
B|Delete and restore branch|/branches|parity|-|M|present
B|Rename branch|/branches|parity|-|L|present
B|Branch protection rules|/settings/branches|partial|css|M|form style differs
B|Rulesets|-|partial|fork|L|protection rules only
B|Tags page|/tags|parity|-|L|present
B|Tag protection|/settings/tags|parity|-|L|present
L|Releases list cards|/releases|partial|css|M|style differs
L|Release assets list|/releases|parity|-|M|present
L|Generate release notes|/releases/new|verify|-|L|check 28.4
L|Draft and pre-release badges|/releases|parity|-|L|present
L|Latest release badge|/releases|parity|-|L|present
L|Release reactions|-|missing|fork|L|not in Gitea
L|Releases RSS feed|/releases.rss|parity|-|L|present
I|Issues list Open/Closed toggle with counts|/issues|partial|css|H|style differs
I|Search with qualifiers (is:open label:x)|/issues|partial|fork|M|keyword plus dropdown filters
I|Author, Label, Milestone, Assignee, Sort dropdowns|/issues|partial|css|M|style differs
I|Labels and Milestones buttons with counts|/issues|parity|-|M|present
I|Green New issue button|/issues|done|css|M|green primary from r1
I|Empty state message|/issues|partial|css|L|style differs
I|Issue forms (YAML templates)|/issues/new|parity|-|M|present
I|Issue timeline|/issues/{n}|partial|css|H|timeline spacing and icons differ
I|Write/Preview comment box|/issues/{n}|partial|css|M|tab style differs
I|Markdown toolbar|/issues/{n}|parity|-|M|present
I|Attach files by drag, drop or paste|/issues/{n}|parity|-|M|present
I|Comment menu (copy link, quote, reference, edit, hide, delete)|/issues/{n}|parity|-|M|present
I|Reactions|/issues/{n}|parity|-|L|present
I|Sidebar: assignees, labels, projects, milestone|/issues/{n}|partial|css|M|style differs
I|Subscribe/unsubscribe in sidebar|/issues/{n}|parity|-|L|present
I|Participants avatars|/issues/{n}|parity|-|L|present
I|Lock conversation|/issues/{n}|parity|-|L|present
I|Pin issue|/issues/{n}|parity|-|L|present
I|Transfer issue to another repo|-|missing|fork|L|not in Gitea
I|Sub-issues|-|missing|fork|M|not in Gitea
I|Issue types|-|missing|fork|L|not in Gitea
I|Custom issue fields|-|missing|fork|L|not in Gitea
I|Task list progress|/issues|parity|-|L|present
I|Saved replies|-|missing|fork|L|not in Gitea
I|Issue dependencies|/issues/{n}|parity|-|L|present
I|Close as completed / not planned|/issues/{n}|missing|fork|M|single close action
I|Mark as duplicate|-|missing|fork|L|not in Gitea
I|Label pill colors and shape|/labels|partial|css|M|style differs
I|Labels page with descriptions|/labels|partial|css|L|style differs
I|Default label sets|/labels|parity|-|L|present
I|Milestones with progress bars|/milestones|partial|css|L|style differs
I|Milestone due dates|/milestones|parity|-|L|present
I|@ and # autocomplete|/issues/{n}|parity|-|M|present
P|PR list with check icons|/pulls|partial|css|M|style differs
P|Draft PRs|/pulls|parity|-|M|present
P|PR header with state badge (Merged purple)|/pulls/{n}|partial|css|H|badge colors differ
P|PR tabs: Conversation, Commits, Checks, Files changed|/pulls/{n}|partial|css|H|tab style differs
P|Files changed file tree|/pulls/{n}/files|parity|-|M|present
P|Viewed checkboxes|/pulls/{n}/files|parity|-|M|present
P|Inline review comments|/pulls/{n}/files|parity|-|H|present
P|Multi-line comment ranges|-|missing|fork|M|single-line only
P|Suggested changes with apply|-|missing|fork|M|not in Gitea
P|Review submit: comment, approve, request changes|/pulls/{n}/files|parity|-|H|present
P|Requested reviewers and CODEOWNERS|/pulls/{n}|parity|-|M|present
P|Merge box with merge, squash, rebase|/pulls/{n}|partial|css|H|style differs
P|Auto-merge when checks pass|/pulls/{n}|parity|-|M|present
P|Merge queue|-|missing|fork|L|not in Gitea
P|Update branch button|/pulls/{n}|parity|-|M|present
P|Delete branch after merge|/pulls/{n}|parity|-|L|present
P|Revert merged PR button|-|missing|fork|M|not in Gitea
P|Web conflict resolution|-|missing|fork|L|not in Gitea
P|PRs from forks|/compare|parity|-|M|present
P|Recently pushed branch banner|/{o}/{r}|parity|-|M|present
P|Closing keywords link issues|/pulls/{n}|parity|-|M|present
P|Diff stat bar|/pulls/{n}/files|partial|css|L|style differs
P|Hide whitespace toggle|/pulls/{n}/files|parity|-|L|present
P|PR templates|/compare|parity|-|L|present
P|.patch and .diff URLs|/pulls/{n}.diff|parity|-|L|present
P|Diff colors (Primer green/red)|/pulls/{n}/files|partial|css|H|palette differs
X|Actions tab with workflow runs|/actions|partial|infra|M|no runner: 1GB RAM
X|Run logs view|/actions/runs/{n}|partial|infra|M|no runner
X|Re-run jobs|/actions/runs/{n}|partial|infra|L|no runner
X|External CI status checks via API|/commits|parity|-|M|commit status API works
X|Secrets and variables|/settings/actions|parity|-|L|present
X|Deployment environments with protection|-|missing|fork|L|not in Gitea
X|Artifacts|/actions/runs/{n}|partial|infra|L|no runner
W|Projects kanban board|/projects|partial|css|M|style differs
W|Projects table view, custom fields, iterations|-|missing|fork|L|board only
W|Wiki|/wiki|partial|css|L|style differs
W|Discussions|-|missing|fork|M|not in Gitea
N|Pulse / activity summary|/activity|parity|-|L|present
N|Contributors graph|/activity/contributors|parity|-|L|present
N|Code frequency|/activity/code-frequency|parity|-|L|present
N|Traffic views and clones|-|missing|fork|L|not in Gitea
N|Dependency graph|-|missing|fork|L|not in Gitea
N|Commit graph / network|/graph|parity|-|L|present
Y|Security tab with advisories|-|missing|fork|L|not in Gitea
Y|Dependabot alerts|-|missing|fork|L|not in Gitea
Y|Secret scanning push protection|-|missing|fork|M|not in Gitea; we scan before push in CI
Y|Code scanning|-|missing|infra|L|needs runner
Y|SECURITY.md rendering|/src/...|parity|-|L|present
T|Settings page with left nav|/settings|partial|css|M|nav style differs
T|Rename, visibility, danger zone|/settings|parity|-|M|present
T|Collaborators / manage access|/settings/collaboration|partial|css|L|style differs
T|Team access for org repos|/settings/collaboration|parity|-|L|present
T|Webhooks|/settings/hooks|parity|-|M|present
T|Deploy keys|/settings/keys|parity|-|L|present (SSH off)
T|Push and pull mirrors|/settings|parity|-|L|present
T|Transfer ownership|/settings|parity|-|L|present
T|Archive repository|/settings|parity|-|L|present
T|Pages hosting|-|missing|fork|L|not in Gitea
T|Autolink references|-|missing|fork|L|not in Gitea
T|Interaction limits|-|missing|fork|L|not in Gitea
T|Push email notifications|-|missing|owner|L|needs mailer
S|Settings left nav with sections|/user/settings|partial|css|H|nav style differs
S|Public profile: name, bio, URL, avatar|/user/settings|partial|css|M|form style differs
S|Pronouns|/user/settings|verify|-|L|check 28.4 field
S|Social account links|-|missing|fork|L|single website field
S|Emails: add, primary|/user/settings/account|parity|-|M|present
S|Keep email private|/user/settings/account|done|ini|M|DEFAULT_KEEP_EMAIL_PRIVATE=true
S|Backup email for resets|-|missing|fork|L|not in Gitea
S|Theme picker|/user/settings/appearance|parity|-|M|present
S|Accessibility settings|-|missing|fork|L|not in Gitea
S|Notification preferences|/user/settings/account|partial|owner|L|email-only, mailer off
S|SSH keys page|/user/settings/keys|partial|infra|M|keys storable, SSH transport off
S|GPG keys page|/user/settings/keys|parity|-|M|present
S|SSH signing key verification|/user/settings/keys|parity|-|L|present
S|Scoped personal access tokens|/user/settings/applications|parity|-|H|verified by smoke test
S|Fine-grained per-repo tokens|-|missing|fork|M|scopes are per category
S|Token expiration dates|-|missing|fork|M|tokens do not expire
S|OAuth apps (developer settings)|/user/settings/applications|parity|-|L|present
S|Authorized OAuth apps|/user/settings/applications|parity|-|L|present
S|2FA and passkey settings|/user/settings/security|partial|css|M|style differs
S|Blocked users|/user/settings/blocked_users|parity|-|L|present
S|Delete account|/user/settings/account|parity|-|L|present
S|Repositories list in settings|/user/settings/repos|parity|-|L|present
S|Organizations list in settings|/user/settings/organization|parity|-|L|present
S|Change username|/user/settings|parity|-|L|present
U|Profile left column (avatar, name, bio, followers)|/{u}|partial|css|H|layout differs
U|Profile README|/{u}|parity|-|M|.profile repo
U|Contribution heatmap|/{u}|partial|css|M|colors differ
U|Achievements|-|missing|fork|L|not in Gitea
U|Followers and following|/{u}|parity|-|L|present
U|Stars tab|/{u}?tab=stars|parity|-|L|present
U|Status emoji / busy|-|missing|fork|L|not in Gitea
U|Org badges on profile|/{u}|parity|-|L|present
O|Org home with repos list|/{org}|partial|css|M|style differs
O|Org README|/{org}|parity|-|L|.profile repo
O|Org people and teams|/org/{org}/teams|parity|-|M|present
O|Org settings|/org/{org}/settings|parity|-|L|present
O|Require 2FA for org members|-|verify|ini|M|check 28.4 support
O|Org audit log|-|missing|fork|M|not in Gitea
O|Verified domains|-|missing|fork|L|not in Gitea
O|Org projects|/org/{org}/projects|parity|-|L|present
O|Enterprise SSO / SAML|-|missing|fork|L|OIDC via auth source possible, SAML not
F|Notifications inbox with filters|/notifications|partial|css|M|style differs
F|Pin / mark read / mark done|/notifications|parity|-|L|present
F|Watching and subscriptions list|/notifications/subscriptions|parity|-|L|present
F|Email notifications|-|missing|owner|H|needs mailer
F|Per-org notification routing|-|missing|fork|L|not in Gitea
E|Explore repositories|/explore/repos|partial|css|M|style differs
E|Explore users and orgs|/explore/users|parity|-|L|present
E|Trending repositories|-|missing|fork|L|not in Gitea
E|Browse by topic|/explore/repos?q=|parity|-|L|topic filter
E|Unified search page with type facets|/explore/repos|partial|fork|M|separate explore pages
E|Cross-repo issue and PR lists|/issues, /pulls|parity|-|M|present
Q|New repository form|/repo/create|partial|css|M|style differs
Q|Live repo name availability check|-|missing|fork|L|validated on submit
Q|Import repository|/repo/migrate|verify|-|M|check outbound migration from VM
Q|Import issues and PRs from GitHub|/repo/migrate|verify|-|M|needs GitHub token per import
Q|Mirror repository|/repo/migrate|parity|-|L|present
Q|New organization form|/org/create|parity|-|L|present
Q|Package registry (npm, PyPI, container, ...)|/{o}/-/packages|parity|-|M|present
Q|Large container pushes through Cloudflare|-|partial|infra|M|100MB upload limit per request
M|Native iOS app|-|missing|fork|L|no app; mobile web only
M|Bottom nav on mobile (Home, Inbox, Explore)|all pages|missing|template|M|needs template and CSS
M|Mobile repo home stacked card (Star, Issues, PRs rows)|/{o}/{r}|partial|css|M|desktop layout squeezed
M|Mobile file list full-width rows|/{o}/{r}|partial|css|H|columns overflow
M|Mobile code view font and scroll|/src/...|partial|css|M|small font, overflow
M|Mobile issues list|/issues|partial|css|M|filters wrap badly
M|Mobile PR diff unified|/pulls/{n}/files|partial|css|M|split view too wide
M|Mobile search page|/explore/repos|partial|css|L|layout
M|Mobile explore and trending|-|missing|fork|L|no trending
M|Push notifications|-|missing|fork|L|not possible
M|PWA install manifest|/assets/manifest.json|parity|-|L|present
M|44px touch targets|all pages|partial|css|M|small icon buttons
M|Mobile header search icon|all pages|missing|template|L|no search in header
M|Mobile settings nav collapse|/user/settings|partial|css|M|side nav stacks above content
V|REST API|/api/v1|parity|-|M|present
V|Swagger API docs|/api/swagger|parity|-|L|ENABLE_SWAGGER default
V|GraphQL API|-|missing|fork|L|not in Gitea
V|Webhook payloads|/settings/hooks|parity|-|M|GitHub-like payloads
V|Git over HTTPS with tokens|/{o}/{r}.git|done|-|H|verified by smoke test
V|Git over SSH|-|missing|infra|M|DISABLE_SSH; needs direct port or tunnel
V|Git LFS|/{o}/{r}.git/info/lfs|parity|-|M|LFS_START_SERVER=true
V|Pushes above 100MB|-|partial|infra|M|Cloudflare request limit
V|Daily backups|-|done|-|H|systemd timer, 7 kept
V|Off-VM backup copies|-|missing|infra|H|backups stay on VM
V|Health check with auto-restart|-|done|-|H|every 5 min
V|Public status page|-|missing|infra|L|none
V|Uptime alerting|-|missing|infra|M|none
"""


def main():
    out = sys.argv[1]
    overrides = {}
    if len(sys.argv) > 2 and os.path.exists(sys.argv[2]):
        with open(sys.argv[2], encoding="utf-8") as fh:
            overrides = json.load(fh)
    rows, counters = [], collections.Counter()
    for line in ROWS.strip().splitlines():
        area, feature, route, status, fix, value, gap = [p.strip() for p in line.split("|")]
        counters[area] += 1
        rid = f"{area}{counters[area]:02d}"
        rnd = ""
        if rid in overrides:
            status = overrides[rid].get("status", status)
            fix = overrides[rid].get("fix", fix)
            rnd = str(overrides[rid].get("round", ""))
            gap = overrides[rid].get("note", gap)
        rows.append((rid, area, feature, route, status, fix, value, gap, rnd))

    log = ""
    if os.path.exists(out):
        with open(out, encoding="utf-8") as fh:
            text = fh.read()
        i = text.find("## Round log")
        if i >= 0:
            log = text[i:].rstrip() + "\n"
    if not log:
        log = "## Round log\n"

    by_status = collections.Counter(r[4] for r in rows)
    by_fix = collections.Counter(r[5] for r in rows)
    open_by_fix = collections.Counter(r[5] for r in rows if r[4] in ("partial", "missing", "verify"))
    lines = [
        "# QuantGit GitHub parity ledger",
        "",
        "Target: https://git.quantrinity.in (Gitea 28.4.0, MIT). Generated by "
        "`quantgit-custom/tools/build_ledger.py`; edit the script or the overrides file, not this table.",
        "",
        "Status: done = shipped by QuantGit; parity = Gitea already matches; partial = exists with a gap; "
        "missing = absent; verify = needs a live check; replaced = dropped in favour of a self-hosted alternative.",
        "Fix: template, css, ini (no Go build); fork = not possible without a Gitea fork; "
        "infra = needs more VM or an external service; owner = needs an owner decision or credential.",
        "",
        f"Rows: {len(rows)}. By status: " + ", ".join(f"{k} {v}" for k, v in sorted(by_status.items())) + ".",
        "Open rows by fix: " + ", ".join(f"{k} {v}" for k, v in sorted(open_by_fix.items())) + ".",
        "",
        "Mobbin references (GitHub web unless noted): "
        + "; ".join(f"{AREAS[a]}: {v}" for a, v in REFS.items()) + " (M = GitHub iOS).",
        "",
    ]
    for area, title in AREAS.items():
        part = [r for r in rows if r[1] == area]
        if not part:
            continue
        lines += [f"## {area}. {title}", "",
                  "| ID | GitHub feature | QuantGit route | Status | Fix | Value | Gap / note | Round |",
                  "| --- | --- | --- | --- | --- | --- | --- | --- |"]
        for rid, _a, feat, route, st, fix, val, gap, rnd in part:
            lines.append(f"| {rid} | {feat} | `{route}` | {st} | {fix} | {val} | {gap} | {rnd} |")
        lines.append("")
    with open(out, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines) + "\n" + log)
    print(f"rows={len(rows)}")
    print("status:", dict(sorted(by_status.items())))
    print("fix(all):", dict(sorted(by_fix.items())))
    print("fix(open):", dict(sorted(open_by_fix.items())))


if __name__ == "__main__":
    main()
