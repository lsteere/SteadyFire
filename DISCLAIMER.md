# Disclaimer

**Read this before using SteadyFire to control anything you depend on.**

SteadyFire connects to and controls real physical devices — locks, garage
doors, water valves, sirens, lighting, sensors, and more. This document
explains, in plain language, the limits of what the software can promise you.
It supplements, and does not replace, the formal warranty disclaimer and
limitation of liability in Sections 15–16 of the [LICENSE](LICENSE)
(GNU AGPL-3.0), which govern legally.

It covers every part of SteadyFire: the server, the app you open in a browser, and
the **SteadyFire Helper** app for Android, which has a section of its own below.

## No warranty

SteadyFire is provided **"as is," with no warranty of any kind**, express or
implied — including no warranty of merchantability, fitness for a particular
purpose, or non-infringement. You use it entirely at your own risk.

## Not a life-safety, security, or fire/gas-detection system

SteadyFire is **not certified** to any life-safety, security, fire, smoke,
carbon-monoxide, or flood-detection standard (e.g. UL, EN, or equivalent), and
must not be relied upon as your sole means of:

- detecting fire, smoke, gas, or carbon monoxide;
- detecting water leaks or flooding where failure could cause significant
  property damage;
- home security, intrusion detection, or access control;
- medical alert, life support, or care of a vulnerable person;
- any other application where a software or hardware failure could
  reasonably lead to injury, death, or substantial property loss.

If you use SteadyFire alongside sensors or actuators that touch any of the
above (a leak sensor tied to a shutoff valve, a smart lock, a siren), keep an
**independent, purpose-built, certified system** in place for that function.
SteadyFire's Watches, Routines, and notifications are conveniences layered on
top of your devices — never your only line of defense.

## No guarantee of availability or timely action

Routines and Watches depend on your network, power, third-party device
firmware, third-party protocol middleware, and the underlying hardware all
working correctly at the moment they're needed. Any of these can fail
silently. SteadyFire does not guarantee that a Watch will fire, a Routine will
run, or a notification will arrive in time — or at all.

## Alpha / pre-release status

This software is under active development and has not reached a stable, feature-complete release. It may contain bugs that cause devices to behave unexpectedly, including failing to act, acting incorrectly, or acting when not intended. This risk extends to the devices and particularly to the server the software runs on. A buggy loop could potentially flood your email, fill up your hard drive with data, and even make your server unresponsive. For example, during testing, faulty logic sent over 1.5 million commands to a thermostat un-noticed over a short period of time. Millions of records were added to log files and the server became unresponsive. There may be more bugs like this that we haven't yet uncovered.

## The SteadyFire Helper app for Android

The SteadyFire Helper is different from the rest of SteadyFire. It is not a
page in a browser, which limits what a page can do to your phone. It is an app
installed on the phone, and it uses the phone's Bluetooth and network
directly.

- **It acts on your server's instructions.** While it is helping, the server
  you agreed to can use the phone's Bluetooth to connect to, read from and
  write to any Bluetooth Low Energy device in reach, not only the one you are
  adding. Agree only to a server you run or fully trust.
- **Its connection may not be encrypted.** On a home network it is normally
  plain HTTP, and someone on that network could read it, change it, or pose as
  your server.
- **It keeps running** while you use another app or lock the phone, until it
  finishes or you cancel it.
- **It may affect your phone.** It may interfere with other Bluetooth
  connections (headphones, a watch, a car, a medical device), use battery, or
  cause the phone or its apps to slow down, stop responding or restart. Do not
  use it on a phone you depend on for a medical device or for emergency calls.
- **It is not from an app store.** No store has reviewed it, and installing it
  may mean allowing apps from your browser or turning off a protection such as
  Auto Blocker. That is your choice and your risk: turn it back on afterward.
  Download the helper only from your own server or the SteadyFire project.
- **It does not update itself.** You are responsible for installing newer
  versions, including security fixes.

You install and use it entirely at your own risk. To the maximum extent
permitted by law, the authors and contributors are not liable for any damage
to or loss of use of your phone or any other device, loss of data, loss of
privacy, or cost of repair or replacement arising from it.

## Limitation of liability

To the maximum extent permitted by applicable law, the authors and
contributors of SteadyFire shall not be liable for any claim, damages, or
other liability — whether in an action of contract, tort, or otherwise —
arising from, out of, or in connection with the software or its use,
including but not limited to injury, death, or property damage, and
including where a Contributor has been advised of the possibility of such
damages. See LICENSE Sections 15–16 for the full legal text governing this
project.

## Your responsibility

You are solely responsible for the safe selection, installation,
configuration, and ongoing monitoring of any device you connect to
SteadyFire, and for complying with any building code, insurance requirement,
or local regulation that applies to those devices.
