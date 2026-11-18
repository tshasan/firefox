# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

## Confirmations shown when an AI agent driving the browser asks to do
## something sensitive.
##
## Variables:
##   $site (string) - The host name of the site, such as "example.com"

pageportal-confirm-title = Allow AI agent?
pageportal-confirm-allow = Allow
pageportal-confirm-dont-allow = Don’t Allow

pageportal-confirm-user-open = An AI agent wants to open { $site } while signed in as you. Until you restart { -brand-short-name }, it will be able to see this site with your logins and cookies.
pageportal-confirm-user-act = An AI agent wants to click and type on { $site } while signed in as you. Until you restart { -brand-short-name }, it will be able to act on this site with your logins and cookies.
pageportal-confirm-password = An AI agent wants to type into a password field on { $site }.
pageportal-confirm-payment = An AI agent wants to fill in payment card details on { $site }.

# Variables:
#   $destination (string) - The host name the form sends its data to, such as "example.org"
pageportal-confirm-cross-origin-submit = An AI agent wants to submit a form on { $site } that sends your data to { $destination }.

## Confirmations Firefox asks for before every action of an AI agent that has
## read web pages in a conversation holding the user's private data.
##
## Variables:
##   $site (string) - The host name of the site, such as "example.com"
##   $role (string) - The kind of element, such as "button" or "textbox"
##   $name (string) - The element's label, such as "Email"

pageportal-confirm-reason-private-untrusted = The agent has read web pages in a conversation that has your private data. A page could have told it to send that data somewhere. Only allow this if it is what you asked for.
pageportal-confirm-agent-click = An AI agent wants to click the { $role } “{ $name }” on { $site }.
# Variables:
#   $value (string) - The text the agent would type
pageportal-confirm-agent-fill = An AI agent wants to type “{ $value }” into the { $role } “{ $name }” on { $site }.
# Variables:
#   $value (string) - The option the agent would choose
pageportal-confirm-agent-select = An AI agent wants to choose “{ $value }” in the { $role } “{ $name }” on { $site }.
pageportal-confirm-agent-check = An AI agent wants to check the { $role } “{ $name }” on { $site }.
pageportal-confirm-agent-uncheck = An AI agent wants to uncheck the { $role } “{ $name }” on { $site }.
# Variables:
#   $key (string) - The key, such as "Enter"
pageportal-confirm-agent-press = An AI agent wants to press { $key } on { $site }.
# Variables:
#   $key (string) - The key, such as "Enter"
pageportal-confirm-agent-press-element = An AI agent wants to press { $key } in the { $role } “{ $name }” on { $site }.
pageportal-confirm-agent-scroll = An AI agent wants to scroll the page on { $site }.
