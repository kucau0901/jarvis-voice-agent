# How Jarvis reaches you

Jarvis speaks first: "remind me at five to call the office", "time to leave
for the dentist", a daily routine, the result of a background job, a note you
asked it to send to your phone. This page is about how those reach you.

**The short version:** turn notifications on once, on your phone (**Settings →
Alerts → This device → Turn on**). That is all. The Jarvis app does not need
to be open, the car does not need to be on, and nothing else, such as Telegram,
needs setting up. After restarting the phone, there is nothing to do.

## Where an alert goes

Jarvis tries, in order, and stops at the first that reaches you:

1. **A Jarvis screen in front of someone** — the car's screen, a browser tab
   you are looking at, the glasses' phone app. It shows the alert, and says it
   aloud if you are talked to about alerts (below) and that screen may speak
   (**Settings → Alerts → This device**). It counts only
   if the screen confirms within four seconds; a tab in the background does
   not. The desktop app counts while the computer is in use, its window
   behind others or not, and shows the alert as a notification.
2. **Notifications**, on every device of yours where you turned them on, all
   at once. With a family, each person's go only to their own devices.
3. **The optional extras** set up in **Settings → Alerts**: Telegram, ntfy, a
   webhook, Home Assistant. Used only if nothing before them worked.

An urgent alert goes to all of them. The order can be changed in **Settings →
Alerts**.

"Send that to my phone" skips step 1: it goes straight to your notifications,
even when you ask from the car.

## Talking about alerts

Every alert is in your **Chat** too, family messages included, as Jarvis's
message under its title, there when you next open Jarvis on any screen of
yours, so you can answer it there ("yes, lock it", or for a family message
"tell her yes"). Each person's alerts are in their own Chat only. If
the house says the same thing twice in a few minutes (a door unlocked, then
unlocked again) with nothing from you in between, it is in Chat once.

With **Talk to me about alerts** on (**Family → You → Alerts**, on unless you
turn it off), a screen that can speak says each alert that is meant to be
heard and listens for your reply: in Ray-Ban glasses, the phone app says it
and you answer aloud, in a Live session if Live voice is on, or turn by turn
if not. Off, alerts are still in Chat and still a notification, but nothing
says them. You can also ask Jarvis: "stop talking to me about alerts", "read
my alerts to me again". **This device** in Settings → Alerts is a second,
per-screen switch: a desk can stay quiet while the glasses speak.

For the family room, two more choices in **Family → You → Alerts**:

- **Say family-room messages too** (on unless you turn it off): off, the
  room's messages are in Chat and a notification, but not said; direct
  messages still are.
- **Answer a family-room message**: when you answer one aloud ("tell them
  yes"), it goes **to whoever wrote it** (the default) or **in the family
  room** for everyone. A direct message is always answered to its sender.

**Asking back on Telegram.** With **Settings → Alerts → Ask Jarvis on
Telegram** on, the bot answers too: a message from a private chat someone
gave in **Family → You → Telegram** is answered as that person, within their
hours, without Hermes or anything on a screen. A chat nobody gave is told its
number, and nothing else. Saving the setting points the bot at Jarvis, so
anything that read the bot with getUpdates stops working.

## Turning on notifications

On each device you want them on:

- **Android:** open Jarvis in Chrome (from the Home Screen icon, if you added
  one), then **Settings → Alerts → This device → Turn on**, and allow
  notifications when asked.
- **iPhone and iPad:** add Jarvis to the Home Screen first (Share → Add to Home
  Screen), open it from there, then **Settings → Alerts → This device → Turn
  on**. Safari only offers notifications to an app on the Home Screen.
- **A computer:** the same, in Chrome, Edge, Firefox or Safari.

**Settings → Alerts** lists every device that receives them, and **Remove**
takes one off.

## Do I need to keep Jarvis open?

No. A notification is carried by your phone's own push service (Google's on
Android, Apple's on iPhone) and shown by the browser in the background. With
Jarvis closed, the phone locked, or after a restart, it still arrives. In a
family, a member's notifications last as long as their sign-in on that
screen, which ends after six months without opening Jarvis there; tapping a
notification counts as opening it. The text
is encrypted for your browser; the push service carries it without being able
to read it. Tap a notification and Jarvis opens on that alert.

Each time you open Jarvis, it quietly checks in the device's notifications
with your Jarvis again, so one that slipped off the list (a push service can
replace them now and then) is back without you doing anything. A device you
removed yourself in **Settings → Alerts** stays removed until you turn
notifications on again on it.

You need to turn notifications on again only if, on that device, you clear the
browser's or the site's data, remove Jarvis from the Home Screen, or block its
notifications. Jarvis notices a device that has gone and takes it off the list.

## How quickly, and how long they wait

- **Within seconds, even on an idle phone.** Every alert is sent as high
  priority, so a phone lying on a table with the screen off is woken for it
  rather than told at its next battery-saving check.
- **Up to a day, if the phone is off or out of signal.** The push service
  holds the notification and delivers it when the phone is back.
- **Except "time to leave".** That one is held only until the appointment
  starts. After that it is of no use, so a phone that was off all along is not
  told late.

## When a job asks for your OK

A background job does not act on its own. What it would do (lock the car,
add an event, archive an email, send one it wrote, a Home Assistant call)
comes with its result as a card whose button says what it does (**Lock**,
**Add**, **Archive**, **Send**; **Approve** for a house or MCP call) beside
**Not now**, unless it is
a kind that can be undone which you let jobs do without asking: then it is
done, and the alert says so. Anything irreversible, and anything for the
house, always asks. Tap the
notification to open Jarvis on that alert; the same card is under the job's
answer in the chat. Nothing on a notification approves anything, so a phone
that is locked, or a notification someone else sees, cannot. Telegram, ntfy
and Home Assistant only say that something is waiting. A card waits a day
(a one-off invitation's, no later than the meeting's start; an all-day
one's, no later than the end of its day; one for later, no later than half
an hour past its time, or its event's start; one for an email that needs
you, a week).

A brief's cards (answering an invitation, archiving old promotions) come the
same way, with **Don't suggest this again** in place of Not now: tapped, the
next brief leaves that one out for 30 days. Archived promotions can be put
back for a week, from the card.

Cards for mail that needs you (Settings → Google → Tasks from your mail) come
in a quiet **Your mail** alert, with **Open in Gmail** and **Don't suggest
this again**; one goes by itself once you reply in Gmail.

Some of what a job or a brief proposes is for later: at a time, before a
calendar event, or when you get home or leave (that needs Home Assistant and
your Home Assistant person in Family). It waits in Jobs → Later, where
**Don't do this** drops it (on a brief's, **Don't suggest this again**), and
comes as a **Ready now** alert with its card when its time comes.

## When a job asks you something

A background job may ask what only you can settle ("front only, or front and
rear?"), three times at most. It comes as an alert titled **A question:** and the
job's name, with its choices, and is answered there, in the chat, in **Jobs**, on
Home under **Now**, or in words: to Jarvis by voice, on a device, or by replying
in Telegram. ntfy and Home Assistant only show it. Nothing waits on the answer
that does not need it; when nothing else is left the job waits a day, and nobody
answers for you. **Go on without me** has it finish without.

## Check that it works

1. On your phone, close Jarvis and lock the screen.
2. On another screen, the car or a laptop: **Settings → Alerts → Test**.
3. The notification should arrive within seconds.

The Test is the house's, so it reaches the first person's devices (whoever set
up the family). Anyone else checks their own by asking Jarvis to "send a note
to my phone".

**Settings → Alerts** also shows the last few alerts and how each one went:
"shown on the car", "1 of 1 device accepted", or what failed.

## When it doesn't arrive

| What you see | Why | What to do |
|---|---|---|
| Nothing, ever | Notifications are not on for this device, or the phone blocks them. | On the phone: **Settings → Alerts → This device → Turn on**. Then check the phone's own notification settings for Jarvis (or Chrome). |
| Nothing, since clearing data or reinstalling | That removed the device's notifications. | Turn them on again on that device. |
| Late, or only when you pick up the phone | Battery saving is holding the browser back, or Do Not Disturb is on. | Let Chrome (or Jarvis) run in the background, "Unrestricted" in the phone's battery settings. Check Do Not Disturb. |
| On iPhone, no "Turn on" | Jarvis was opened in Safari, not from the Home Screen. | Add it to the Home Screen and open it from there. |
| Heard in the car, nothing on the phone | The car's screen was in front of you, so the alert stopped there. | That is by design. Say "send that to my phone" for a copy. |
| A "time to leave" never came | The phone was unreachable until the appointment had started. | By design: it would have been too late. |

## For developers

Raising alerts from elsewhere (Home Assistant, Node-RED, a script), receiving
them on a socket, and the webhook's signature are in the
[device API reference](api.md#alerts).
