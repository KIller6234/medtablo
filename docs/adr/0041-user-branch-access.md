# ADR 0041: rights of a user to separate branches (КК-6)

Date: 2026-12-20. Status: accepted (team lead). Task: P1.16b / P2.8. Builds on ADR 0030 (branches of floors and doctors),
0018 (roles), 0021 (access modes).

## Decisions

1. `User.branchIds` and `Invitation.branchIds` (`text[]`, default empty; one additive migration). **Empty = every branch**, so
   existing accounts do not change.
2. Only `editor` and `viewer` can be limited. `owner` and `admin` always have every branch: the API refuses a list for them
   (409 `branches_not_allowed`), the server ignores a stored one, and promotion to `admin` clears it.
3. The effective set is the intersection of the account's list and `Entitlement.branchIds`. A NULL `branchId` belongs to the
   oldest branch (ADR 0030). A list that matches no existing branch gives access to nothing, never to everything; ids are
   therefore never filtered out when an invitation is accepted.
4. The server enforces it on every route that carries branch data and is open to these roles: floors, doctors (with reorder
   and Excel import), the switcher, screens (list, pairing, move, delete), translations (read, write, counters), ticker zones.
   A foreign branch header is 400 `branch_not_found`, a foreign row is 404 (as for an unknown id). The list is read from the
   database with the session on every request: a change applies without a new sign-in.
5. A limited account sees only screens bound to a floor of its branches (and not assigned to a foreign branch). A screen of
   "all floors" shows every branch, so it is hidden, and such an account cannot create one or widen a screen to it (403
   `branch_forbidden`). An account limited to all existing branches is not narrowed here.
6. The moving line is shared by the screens of every branch, so a limited account only views it: `PUT /api/settings/ticker` is
   403 `branch_forbidden`. `GET` answers `readOnly: true`, the zones of its own floors only and `otherZones: true` when there
   are zones in other branches (no foreign floor id is sent).
7. `GET /api/floors?scope=all` lists the floors of every branch the caller may see (screens panel, ticker zones). Before, the
   panels sent no branch header and got the first branch only, against ADR 0030 item 9. It also keeps to
   `Entitlement.branchIds` for owner and admin. For a limited account it answers `allFloorsAllowed: false`, and the cabinet
   does not offer "all floors".
   Zones of the moving line on floors the caller does not see (also owner and admin, outside the access) are not sent by
   `GET /api/settings/ticker` (`otherZones: true`) and are kept by its `PUT`, also with an empty `floorIds`. "Every screen"
   drops them only when chosen explicitly (`floorIds: []` with `allScreens: true`).
8. A change of the list is journalled (`branches_change`, old and new ids). A support session cannot change it.
9. A limited editor cannot start a test alert (403 `branch_forbidden`; the test covers every screen;
   `GET /api/settings/alerts/status` answers `testStartAllowed: false`). It **may** end one ("Відбій"): that only removes a
   test warning, never a real alert, and starting it again stays refused, so it opens no way around the rule. The price: it
   can cut short a drill started by an administrator (journalled with its login).
10. The cabinet shows nothing about the branches of an account until the list of branches is loaded, reports a failed load
    with a retry, and does not save "nothing ticked" for an account whose branches are all gone without an explicit
    "all branches" confirmation. The API itself takes an empty list as "every branch".

## Exceptions that stay

- The block with a foreign page (SF-8) is written by `admin` and owner only (`PUT /api/settings/embed`), so a limited account
  cannot change it.
- The floor number is unique per clinic (R2.3b), so "number taken" tells that another branch has it.
- The clinic-wide limits of floors and doctors count all branches.
- Every role still reads the settings of the clinic (ticker texts, alert settings and state).
