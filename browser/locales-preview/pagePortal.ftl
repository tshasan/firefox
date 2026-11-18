# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

## Pageportal toolbar button and panel. Pageportal lets AI agents browse in
## tabs the user can watch, called agent tabs.

pageportal-toolbar-button =
    .label = Agent browsing
    .tooltiptext = See what AI agents are doing in your tabs
pageportal-toolbar-button-stopped =
    .label = Agent browsing (stopped)
    .tooltiptext = AI agents are stopped from browsing

pageportal-panel-heading = Agent browsing
pageportal-panel-status-idle = Idle
# $count (Number) - The number of open agent tabs.
pageportal-panel-status-active =
    { $count ->
        [one] { $count } agent tab open
       *[other] { $count } agent tabs open
    }
pageportal-panel-status-stopped = Stopped. Agents can’t act until you resume.

pageportal-panel-stop-button =
    .label = Stop agents
pageportal-panel-resume-button =
    .label = Resume agents

pageportal-panel-sessions-heading = Agent tabs
pageportal-panel-no-sessions = No agent tabs open
pageportal-panel-identity-isolated = Isolated
pageportal-panel-identity-user = Your logins
pageportal-panel-close-session =
    .title = Close agent tab
    .aria-label = Close agent tab

pageportal-panel-activity-heading = Recent activity
pageportal-panel-no-activity = Nothing yet

## Activity lines. $name (String) - The name of the element the agent acted on,
## for example a button’s label.

pageportal-activity-open = Opened a tab
pageportal-activity-navigate = Went to a new page
pageportal-activity-close = Closed a tab
pageportal-activity-click = Clicked an element
pageportal-activity-click-named = Clicked “{ $name }”
pageportal-activity-fill = Typed into a field
pageportal-activity-fill-named = Typed into “{ $name }”
pageportal-activity-select = Chose an option
pageportal-activity-select-named = Chose an option in “{ $name }”
pageportal-activity-check = Toggled a checkbox
pageportal-activity-check-named = Toggled “{ $name }”
pageportal-activity-press = Pressed a key
pageportal-activity-scroll = Scrolled

pageportal-activity-outcome-denied = Denied
pageportal-activity-outcome-stopped = Stopped
pageportal-activity-outcome-error = Failed

##

pageportal-panel-watch-toggle =
    .label = Watch mode
    .description = Show agent tabs and slow down each action so you can follow along
pageportal-panel-hint = To connect an AI assistant, turn on Remote control and use pageportal-mcp, or ask in a { -smart-window-brand-name }.
