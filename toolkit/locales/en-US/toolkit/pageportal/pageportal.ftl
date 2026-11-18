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
