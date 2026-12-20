# Disclaimer

**Read this before using SteadyFire to control anything you depend on.**

SteadyFire connects to and controls real physical devices — locks, garage
doors, water valves, sirens, lighting, sensors, and more. This document
explains, in plain language, the limits of what the software can promise you.
It supplements, and does not replace, the formal warranty disclaimer and
limitation of liability in Sections 15–16 of the [LICENSE](LICENSE.md)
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

## Release status

SteadyFire is beta software. It is under active development and has not reached a stable, feature-complete release. It may contain bugs that cause devices to behave unexpectedly, including failing to act, acting incorrectly, or acting when not intended. This risk extends to the devices and particularly to the server the software runs on. A buggy loop could potentially flood your email, fill up your hard drive with data, and even make your server unresponsive. For example, during testing, faulty logic sent over 1.5 million commands to a thermostat un-noticed over a short period of time. Millions of records were added to log files and the server became unresponsive. There may be more bugs like this that we haven't yet uncovered.

## The SteadyFire Helper app for Android

SteadyFire Helper is an app you install on an Android phone. Unlike a web
page, it can use the phone's Bluetooth and network directly. Please read these
points before you use it.

- **Your server controls it.** While the helper is running, your server can
  use the phone's Bluetooth to connect to any nearby Bluetooth device, not just
  the one you are adding. Only allow a server you run yourself or fully trust.
- **The connection may not be private.** On a home network, the helper usually
  talks to your server without encryption. Someone else on that network could
  see that traffic, change it, or pretend to be your server.
- **It keeps running in the background.** It continues while you use other
  apps or lock the phone, until it finishes or you cancel it.
- **It may affect your phone.** It may disrupt other Bluetooth connections,
  such as headphones, a watch, a car or a medical device. It uses battery, and
  it could make the phone or its apps slow down, freeze or restart. Do not use
  it on a phone you rely on for a medical device or for emergency calls.
- **It does not come from an app store.** No app store has checked it. To
  install it, you may have to allow apps from your browser or turn off a
  protection such as Samsung's Auto Blocker. If you do, turn the protection
  back on afterward. Download the helper only from your own server or from the
  SteadyFire project.
- **It does not update itself.** You need to install new versions yourself,
  including security fixes.

You install and use the helper at your own risk. As far as the law allows, its
authors and contributors are not responsible for any damage or loss it causes.
That includes damage to your phone or other devices, not being able to use
them, lost data, lost privacy, and the cost of repair or replacement.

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
