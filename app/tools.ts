// Every tool the assistant can run on the phone.
// The server sends a tool name + arguments, and runTool() runs the right function.

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as IntentLauncher from "expo-intent-launcher";
import * as Calendar from "expo-calendar/legacy";
import * as Notifications from "expo-notifications";
import * as Linking from "expo-linking";
import * as Battery from "expo-battery";
import * as Clipboard from "expo-clipboard";
import * as Location from "expo-location";
import * as SMS from "expo-sms";
import * as Contacts from "expo-contacts";
import * as MailComposer from "expo-mail-composer";
import { InstalledApps, RNLauncherKitHelper } from "react-native-launcher-kit";
import { Platform } from "react-native";
import { AndroidImportance } from "expo-notifications/build/NotificationChannelManager.types";
import * as ScreenControl from "./modules/screen-control";

type Args = Record<string, any>;
type Note = { text: string; at: number };
type AppInfo = { label: string; packageName: string };

// Show reminder notifications even while the app is open.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

// ---------- Small helpers ----------

const isTrue = (value: any) => value === true || value === "true";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Turns text like "2026-12-10T10:00" into a Date, or null if it's invalid.
function parseDate(text: any): Date | null {
  const date = new Date(String(text));
  return isNaN(date.getTime()) ? null : date;
}

async function loadNotes(): Promise<Note[]> {
  const saved = await AsyncStorage.getItem("notes");
  return saved ? JSON.parse(saved) : [];
}

async function saveNotes(notes: Note[]) {
  await AsyncStorage.setItem("notes", JSON.stringify(notes));
}

// ---------- Notes ----------

async function createNote(args: Args) {
  const notes = await loadNotes();
  notes.push({ text: String(args.text), at: Date.now() });
  await saveNotes(notes);
  return "saved";
}

async function listNotes() {
  const notes = await loadNotes();
  return notes.length ? notes.map((n) => n.text).join("; ") : "no notes";
}

async function deleteNote(args: Args) {
  const phrase = String(args.query).toLowerCase();
  const notes = await loadNotes();
  const kept = notes.filter((n) => !n.text.toLowerCase().includes(phrase));
  await saveNotes(kept);
  return `deleted ${notes.length - kept.length} note(s)`;
}

// ---------- Alarm and reminder ----------

async function setAlarm(args: Args) {
  const [hour, minute] = String(args.time).split(":").map(Number);
  await IntentLauncher.startActivityAsync("android.intent.action.SET_ALARM", {
    extra: {
      "android.intent.extra.alarm.HOUR": hour,
      "android.intent.extra.alarm.MINUTES": minute,
      "android.intent.extra.alarm.MESSAGE": "Assistant alarm",
    },
  });
  return `Alarm set for ${args.time}`;
}

async function setReminder(args: Args) {
  const when = parseDate(args.when);
  if (!when || when.getTime() <= Date.now()) {
    return "failed: time must be in the future";
  }

  const permission = await Notifications.requestPermissionsAsync();
  if (!permission.granted) return "failed: notification permission denied";

  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("default", {
      name: "default",
      importance: AndroidImportance.MAX,
    });
  }

  await Notifications.scheduleNotificationAsync({
    content: { title: "Reminder", body: String(args.text) },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: when,
      channelId: "default",
    },
  });
  return `Reminder set for ${when.toLocaleString()}`;
}

// ---------- Calendar ----------

async function createEvent(args: Args) {
  const start = parseDate(args.start);
  if (!start) return "failed: invalid start time";
  const minutes = Number(args.duration_minutes) || 60;
  const end = new Date(start.getTime() + minutes * 60000);

  const permission = await Calendar.requestCalendarPermissionsAsync();
  if (permission.status !== "granted") return "failed: calendar permission denied";

  // Prefer the Google calendar, so the event shows up in Google Calendar.
  const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
  const calendar =
    calendars.find((c) => c.allowsModifications && c.source?.type === "com.google") ??
    calendars.find((c) => c.allowsModifications && c.isPrimary) ??
    calendars.find((c) => c.allowsModifications);
  if (!calendar) return "failed: no writable calendar";

  await Calendar.createEventAsync(calendar.id, {
    title: String(args.title),
    startDate: start,
    endDate: end,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  return `Event "${args.title}" created for ${start.toLocaleString()} in calendar "${calendar.title}"`;
}

async function listEvents(args: Args) {
  const permission = await Calendar.requestCalendarPermissionsAsync();
  if (permission.status !== "granted") return "failed: calendar permission denied";

  const from = new Date();
  const days = Number(args.days) || 1;
  const to = new Date(from.getTime() + days * 86400000);

  const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
  const events = await Calendar.getEventsAsync(calendars.map((c) => c.id), from, to);
  if (!events.length) return "no events";

  return events
    .slice(0, 10)
    .map((e) => `${e.title} at ${new Date(e.startDate).toLocaleString()}`)
    .join("; ");
}

// ---------- Open any installed app ----------

// The list of apps installed on this phone (loaded the first time it's needed).
let installedApps: AppInfo[] = [];

async function loadInstalledApps(): Promise<AppInfo[]> {
  const apps = await InstalledApps.getSortedApps({
    includeVersion: false,
    includeAccentColor: false,
  });
  installedApps = apps.map((app) => ({
    label: app.label,
    packageName: app.packageName,
  }));
  return installedApps;
}

// Lowercase and remove spaces/symbols, so "Google Maps" matches "google maps".
function simplify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Finds apps whose name matches: exact name first, then "starts with", then "contains".
function findApps(apps: AppInfo[], name: string): AppInfo[] {
  const wanted = simplify(name);
  if (!wanted) return [];

  const exact = apps.filter((app) => simplify(app.label) === wanted);
  if (exact.length) return exact;

  const startsWith = apps.filter((app) => simplify(app.label).startsWith(wanted));
  if (startsWith.length) return startsWith;

  return apps.filter((app) => simplify(app.label).includes(wanted));
}

async function openApp(args: Args) {
  const name = String(args.name).trim();

  // Web links open in the browser.
  if (name.toLowerCase().startsWith("http")) {
    await Linking.openURL(name);
    return "opened link";
  }

  let apps = installedApps.length ? installedApps : await loadInstalledApps();
  let matches = findApps(apps, name);

  // Not found? Reload the list in case the app was installed recently.
  if (!matches.length) {
    apps = await loadInstalledApps();
    matches = findApps(apps, name);
  }

  if (!matches.length) return `failed: no installed app matches "${name}"`;
  if (matches.length > 1) {
    const names = matches.slice(0, 5).map((app) => app.label).join(", ");
    return `failed: several apps match "${name}": ${names}. Ask the user which one.`;
  }

  await RNLauncherKitHelper.launchApplication(matches[0].packageName);
  return `opened ${matches[0].label}`;
}

async function openMaps(args: Args) {
  const place = encodeURIComponent(String(args.query));
  const link = isTrue(args.navigate)
    ? `google.navigation:q=${place}`
    : `geo:0,0?q=${place}`;
  await Linking.openURL(link);
  return `opened maps for ${args.query}`;
}

// ---------- Control other apps (read the screen, fill fields, tap buttons) ----------

// Checks that screen control is switched on, then waits only if you asked for a wait.
// Returns an error message, or null if all is well.
async function getReadyForScreenControl(args: Args): Promise<string | null> {
  if (!ScreenControl.isEnabled()) {
    ScreenControl.openAccessibilitySettings();
    return (
      "failed: screen control is off. I opened the Accessibility settings. " +
      "Turn on 'Voice Assistant Screen Control', then ask again."
    );
  }
  const asked = Number(args.delay_seconds);
  const seconds = Math.min(Math.max(isNaN(asked) ? 0 : asked, 0), 15);
  if (seconds > 0) await sleep(seconds * 1000);
  return null;
}

async function readScreen(args: Args) {
  const problem = await getReadyForScreenControl(args);
  if (problem) return problem;
  return await ScreenControl.readScreen();
}

async function fillField(args: Args) {
  const problem = await getReadyForScreenControl(args);
  if (problem) return problem;
  return await ScreenControl.fillField(String(args.label), String(args.text));
}

async function tapElement(args: Args) {
  const problem = await getReadyForScreenControl(args);
  if (problem) return problem;
  return await ScreenControl.tapElement(String(args.label));
}

// Execute a sequence of screen actions in order
interface ScreenStep {
  action: "tap" | "fill" | "read" | "wait" | "hold" | "scroll";
  label?: string;
  text?: string;
  delay_seconds?: number;
  duration_ms?: number;
  direction?: string;
  amount?: string;
}

async function executeScreenSequence(args: Args) {
  const problem = await getReadyForScreenControl(args);
  if (problem) return problem;

  if (!Array.isArray(args.steps)) {
    return "failed: steps must be an array";
  }
  const steps = args.steps as ScreenStep[];
  const stopOnFailure = args.stop_on_failure !== false;
  const results: string[] = [];

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    let result: string;

    // Apply step-level delay if specified
    if (step.delay_seconds && step.delay_seconds > 0) {
      const seconds = Math.min(Math.max(step.delay_seconds, 0), 15);
      await sleep(seconds * 1000);
    }

    switch (step.action) {
      case "tap":
        if (!step.label) {
          result = "failed: tap action requires label";
        } else {
          result = await ScreenControl.tapElement(step.label);
        }
        break;

      case "fill":
        if (!step.label || !step.text) {
          result = "failed: fill action requires label and text";
        } else {
          result = await ScreenControl.fillField(step.label, step.text);
        }
        break;

      case "hold":
        if (!step.label) {
          result = "failed: hold action requires label";
        } else {
          const durationMs = step.duration_ms || 1000;
          result = await ScreenControl.holdElement(step.label, durationMs);
        }
        break;

      case "scroll":
        if (!step.direction) {
          result = "failed: scroll action requires direction";
        } else {
          const amount = step.amount || "medium";
          result = await ScreenControl.scroll(step.direction, amount);
        }
        break;

      case "read":
        result = await ScreenControl.readScreen();
        break;

      case "wait":
        // Already handled above via delay_seconds
        result = "waited";
        break;

      default:
        result = `failed: unknown action "${step.action}"`;
    }

    results.push(`Step ${i + 1} (${step.action}): ${result}`);

    if (stopOnFailure && result.startsWith("failed")) {
      return results.join(" | ");
    }
  }

  return results.join(" | ");
}

// ---------- New screen control actions ----------

async function closeApp(args: Args) {
  const problem = await getReadyForScreenControl(args);
  if (problem) return problem;
  return await ScreenControl.closeApp();
}

async function holdElement(args: Args) {
  const problem = await getReadyForScreenControl(args);
  if (problem) return problem;
  const label = String(args.label);
  const durationMs = Number(args.duration_ms) || 1000;
  return await ScreenControl.holdElement(label, durationMs);
}

async function scroll(args: Args) {
  const problem = await getReadyForScreenControl(args);
  if (problem) return problem;
  const direction = String(args.direction).toLowerCase();
  const amount = String(args.amount || "medium").toLowerCase();
  return await ScreenControl.scroll(direction, amount);
}

async function swipe(args: Args) {
  const problem = await getReadyForScreenControl(args);
  if (problem) return problem;
  const gesture = String(args.gesture).toLowerCase();
  return await ScreenControl.swipe(gesture);
}

async function removeFromRecents(args: Args) {
  const problem = await getReadyForScreenControl(args);
  if (problem) return problem;
  const packageName = args.package_name ? String(args.package_name) : undefined;
  return await ScreenControl.removeFromRecents(packageName);
}

// ---------- Phone info and actions ----------

function flashlight(args: Args) {
  const on = isTrue(args.on);
  const result = ScreenControl.setFlashlight(on);
  return result;
}

async function getBattery() {
  const level = await Battery.getBatteryLevelAsync();
  const state = await Battery.getBatteryStateAsync();
  return `${Math.round(level * 100)}%, ${Battery.BatteryState[state].toLowerCase()}`;
}

async function copyToClipboard(args: Args) {
  await Clipboard.setStringAsync(String(args.text));
  return "copied";
}

async function getLocation() {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) return "failed: location permission denied";

  const position = await Location.getCurrentPositionAsync({});
  let place = "";
  try {
    const [address] = await Location.reverseGeocodeAsync(position.coords);
    if (address) {
      place = ` (${[address.name, address.city, address.region].filter(Boolean).join(", ")})`;
    }
  } catch {
    // Street names are optional, so ignore errors here.
  }
  const { latitude, longitude } = position.coords;
  return `lat ${latitude.toFixed(5)}, lon ${longitude.toFixed(5)}${place}`;
}

async function composeSms(args: Args) {
  if (!(await SMS.isAvailableAsync())) return "failed: SMS not available";
  await SMS.sendSMSAsync([String(args.number)], String(args.message));
  return "message composer opened, user must press send";
}

function simplifyName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function findContactPhone(name: string): Promise<{ name: string; number: string } | null> {
  const permission = await Contacts.requestPermissionsAsync();
  if (!permission.granted) return null;

  const result = await Contacts.Contact.getAllDetails(
    [
      Contacts.ContactField.GIVEN_NAME,
      Contacts.ContactField.FAMILY_NAME,
      Contacts.ContactField.PHONES,
    ],
  );
  const wanted = simplifyName(name);
  if (!wanted) return null;

  const matches = result
    .map((contact) => ({
      name: [contact.givenName, contact.familyName].filter(Boolean).join(" ").trim(),
      number: contact.phones?.find((phone) => phone.number)?.number?.trim() ?? "",
    }))
    .filter((contact) => contact.name && contact.number);

  const exact = matches.filter((contact) => simplifyName(contact.name) === wanted);
  const starts = matches.filter((contact) => simplifyName(contact.name).startsWith(wanted));
  const contains = matches.filter((contact) => simplifyName(contact.name).includes(wanted));
  const match = exact[0] ?? starts[0] ?? contains[0];
  return match ?? null;
}

async function makeCall(args: Args) {
  const contact = await findContactPhone(String(args.name));
  if (!contact) return `failed: no contact matches "${String(args.name)}"`;

  await Linking.openURL(`tel:${contact.number}`);
  return `calling ${contact.name}`;
}

async function sendMessage(args: Args) {
  const contact = await findContactPhone(String(args.name));
  if (!contact) return `failed: no contact matches "${String(args.name)}"`;

  const message = String(args.message);
  await SMS.sendSMSAsync([contact.number], message);
  return `message composer opened for ${contact.name}`;
}

async function sendEmail(args: Args) {
  if (!(await MailComposer.isAvailableAsync())) {
    return "failed: email app is not available";
  }

  const recipient = String(args.recipient).trim();
  const subject = String(args.subject ?? "Message");
  const body = String(args.body ?? "");
  await MailComposer.composeAsync({
    recipients: [recipient],
    subject,
    body,
  });
  return `email composer opened for ${recipient}`;
}

// ---------- Tool list (names must match the server's tool names) ----------

const TOOL_FUNCTIONS: Record<string, (args: Args) => Promise<string> | string> = {
  create_note: createNote,
  list_notes: listNotes,
  delete_note: deleteNote,
  set_alarm: setAlarm,
  set_reminder: setReminder,
  create_event: createEvent,
  list_events: listEvents,
  open_app: openApp,
  close_app: closeApp,
  open_maps: openMaps,
  read_screen: readScreen,
  fill_field: fillField,
  tap_element: tapElement,
  hold_element: holdElement,
  scroll: scroll,
  swipe: swipe,
  remove_from_recents: removeFromRecents,
  execute_screen_sequence: executeScreenSequence,
  flashlight: flashlight,
  get_battery: getBattery,
  copy_to_clipboard: copyToClipboard,
  get_location: getLocation,
  compose_sms: composeSms,
  make_call: makeCall,
  send_message: sendMessage,
  send_email: sendEmail,
};

// App.tsx calls this. It never throws: errors become "failed: ..." text,
// which the model reads and explains to you.
export async function runTool(name: string, args: Args): Promise<string> {
  const toolFunction = TOOL_FUNCTIONS[name];
  if (!toolFunction) return `failed: unknown tool ${name}`;
  try {
    return await toolFunction(args);
  } catch (error: any) {
    return `failed: ${error?.message ?? "unknown error"}`;
  }
}