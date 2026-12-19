// Simple commands the phone understands by itself, with no server and no AI.
// That makes them instant. Anything not matched here goes to the AI as usual.

export type QuickCommand = {
  tool: string;
  args: Record<string, any>;
  intro?: string; // optional words to put before the result, e.g. "Battery is"
};

// Removes quotes around text: "what is ai" -> what is ai
function stripQuotes(text: string): string {
  return text.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
}

export function parseQuickCommand(text: string): QuickCommand | null {
  // Lowercase, tidy "a.m./p.m." into "am/pm", and drop trailing punctuation.
  const t = text
    .toLowerCase()
    .trim()
    .replace(/’/g, "'")
    .replace(/\b([ap])\.m\.?/g, "$1m")
    .replace(/[.!?]+$/, "");

  // "turn on the flashlight", "flashlight off", "torch on"
  const light = t.match(
    /^(?:please )?(?:turn |switch )?(on |off )?(?:the )?(?:flashlight|torch|flash)(?: (on|off))?$/
  );
  if (light) {
    const state = (light[1] ?? light[2] ?? "").trim();
    if (state) return { tool: "flashlight", args: { on: state === "on" } };
  }

  // "battery", "what's my battery", "battery level"
  if (/^(?:what(?:'s| is)(?: my| the)? )?(?:my |the )?battery(?: level| percentage| status)?$/.test(t)) {
    return { tool: "get_battery", args: {}, intro: "Battery is" };
  }

  // "set an alarm at 5 pm", "wake me up at 6:30 am", "set alarm 17:30"
  const alarm = t.match(
    /^(?:set (?:an? |the |my )?alarm|wake me(?: up)?)(?: for| at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/
  );
  if (alarm) {
    let hour = Number(alarm[1]);
    const minute = Number(alarm[2] ?? 0);
    const meridiem = alarm[3];

    if (minute > 59) return null;
    if (meridiem) {
      if (hour < 1 || hour > 12) return null;
      if (meridiem === "pm" && hour < 12) hour += 12;
      if (meridiem === "am" && hour === 12) hour = 0;
    } else if (hour < 13 || hour > 23) {
      return null; // "6" could mean am or pm, so let the AI ask
    }

    const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    return { tool: "set_alarm", args: { time } };
  }

  // "open instagram", "launch the calculator app"
  const open = t.match(/^(?:please )?(?:open|launch|start)\s+(?:the )?(.+?)(?: app)?$/);
  if (open) return { tool: "open_app", args: { name: open[1] } };

  let original = text.trim().replace(/[.!?]+$/, "");

  // "call Teja", "phone Teja"
  const call = original.match(
    /^(?:please\s+)?(?:call|phone|ring)\s+(?:up\s+)?(.+?)(?:\s+on\s+(?:phone|phone call))?$/i
  );
  if (call) {
    return {
      tool: "make_call",
      args: { name: stripQuotes(call[1]) },
    };
  }

  // "send this message to Teja", "send hello to Teja"
  const sendMessageTo = original.match(
    /^(?:please\s+)?send\s+(?:(?:this\s+)?message\s+)?(.+?)\s+(?:to|for)\s+(.+)$/i
  );
  if (sendMessageTo) {
    const possibleMessage = stripQuotes(sendMessageTo[1]);
    const name = stripQuotes(sendMessageTo[2]);
    if (name) {
      return {
        tool: "send_message",
        args: {
          name,
          message: possibleMessage && possibleMessage !== "this" ? possibleMessage : "this message",
        },
      };
    }
  }

  // "send this email to someone@gmail.com"
  const sendEmailDetails = original.match(
    /^(?:please\s+)?send\s+(?:(?:this\s+)?email|mail)\s+(?:to\s+)?([a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,})\s+with\s+subject\s+(.+?)\s+body\s+(.+)$/i
  );
  if (sendEmailDetails) {
    return {
      tool: "send_email",
      args: {
        recipient: sendEmailDetails[1],
        subject: stripQuotes(sendEmailDetails[2]),
        body: stripQuotes(sendEmailDetails[3]),
      },
    };
  }

  const sendEmailTo = original.match(
    /^(?:please\s+)?send\s+(?:(?:this\s+)?email|mail)\s+(?:to\s+)?([a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,})$/i
  );
  if (sendEmailTo) {
    return {
      tool: "send_email",
      args: {
        recipient: sendEmailTo[1],
        subject: "Message",
        body: "This email was created by Voice Assistant.",
      },
    };
  }

  // Common screen commands stay local and can cancel/replace a previous request instantly.
  const scrollDirection = t.match(
    /^scroll\s+(up|down|left|right)(?:\s+(a\s+)?(small|little|medium|large|big))?$/
  );
  if (scrollDirection) {
    const amount = scrollDirection[3] ?? "medium";
    return {
      tool: "scroll",
      args: {
        direction: scrollDirection[1],
        amount: amount === "little" ? "small" : amount === "big" ? "large" : amount,
      },
    };
  }

  if (/^(?:go\s+)?(?:back|back to (?:the )?(?:previous|last) (?:screen|page))$/.test(t)) {
    return { tool: "swipe", args: { gesture: "swipe_back" } };
  }
  if (/^(?:go\s+)?(?:home|to (?:the )?home screen)$/.test(t)) {
    return { tool: "swipe", args: { gesture: "swipe_home" } };
  }

  // ---------- Controlling the app that is open ----------
  // These keep the original capital letters, because the text you say is typed as-is.
  // "..., in 5 seconds" or "wait 5 seconds" at the end means: wait before acting.
  let delay = 0;
  const delayMatch = original.match(/[,\s]+(?:in|after|wait)\s+(\d+)\s*(?:sec|secs|second|seconds)$/i);
  if (delayMatch && delayMatch.index !== undefined) {
    delay = Number(delayMatch[1]);
    original = original.slice(0, delayMatch.index).trim();
  }

  // "fill the name field with Sushanth", "fill in email as me@mail.com"
  const fillWith = original.match(
    /^(?:please\s+)?(?:fill|enter)(?:\s+in)?\s+(?:the\s+)?(.+?)(?:\s+(?:field|box|bar|input))?\s+(?:with|as)\s+(.+)$/i
  );
  if (fillWith) {
    return {
      tool: "fill_field",
      args: { label: fillWith[1], text: stripQuotes(fillWith[2]), delay_seconds: delay },
    };
  }

  // "fill Sushanth in the name field", "type best restaurants in Hyderabad in the search field"
  // The first group is greedy, so the LAST "in" separates your text from the field name.
  const fillIn = original.match(
    /^(?:please\s+)?(?:fill|type|enter|write|put)\s+(.+)\s+(?:in|into|on)\s+(?:the\s+)?(.+?)(?:\s+(?:field|box|bar|input))?$/i
  );
  if (fillIn) {
    return {
      tool: "fill_field",
      args: { label: fillIn[2], text: stripQuotes(fillIn[1]), delay_seconds: delay },
    };
  }

  // "type in hotels", "type Delhi", "enter best pizza"
  // For generic typing, native screen control chooses the focused field,
  // a search-looking field, or the most likely available field.
  const typeIn = original.match(
    /^(?:please\s+)?(?:type(?:\s+in)?|enter|write|put)\s+(?:in\s+)?(.+)$/i
  );
  if (typeIn) {
    const text = stripQuotes(typeIn[1]);
    if (text) {
      return {
        tool: "fill_field",
        args: {
          label: "search",
          text,
          delay_seconds: delay,
        },
      };
    }
  }

  // "tap next", "click the continue button", "press on search"
  const tap = original.match(
    /^(?:please\s+)?(?:tap|click|press|select|choose)\s+(?:on\s+)?(?:the\s+)?(.+?)(?:\s+(?:button|option|link|tab))?$/i
  );
  if (tap) {
    return { tool: "tap_element", args: { label: tap[1], delay_seconds: delay } };
  }

  return null; // not a quick command
}