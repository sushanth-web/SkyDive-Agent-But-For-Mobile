"""
Voice assistant backend.

How it works:
1. The phone sends a message over a WebSocket.
2. We ask the Groq model what to do. It either answers or asks for a tool.
3. Tools run ON THE PHONE. We send the request and wait for the result.
4. For action tools we reply with the result straight away (fast).
   For lookup tools the model reads the result and writes the reply.
"""

import asyncio
import json
import os
import secrets
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket
from openai import AsyncOpenAI, BadRequestError, RateLimitError

load_dotenv()  # reads GROQ_API_KEY etc. from the .env file

# ---------------------------------------------------------------
# Settings (change them with environment variables or the .env file)
# ---------------------------------------------------------------
APP_TOKEN = os.environ.get("APP_TOKEN", "change-me")  # must match the app
MODEL = os.environ.get("MODEL", "openai/gpt-oss-20b")
TIMEZONE = os.environ.get("TZ_NAME", "Asia/Kolkata")
MAX_STEPS = 4       # max model calls for one user message
MAX_HISTORY = 8     # keep only recent context for lower latency
MAX_TOKENS = 240    # limit on model reply length
RATE_LIMIT_RETRIES = int(os.environ.get("RATE_LIMIT_RETRIES", "5"))
RATE_LIMIT_RETRY_DELAY = float(os.environ.get("RATE_LIMIT_RETRY_DELAY", "1"))
MODEL_TIMEOUT_SECONDS = float(os.environ.get("MODEL_TIMEOUT_SECONDS", "45"))

if not os.environ.get("GROQ_API_KEY"):
    raise RuntimeError("Set GROQ_API_KEY in your .env file first")

client = AsyncOpenAI(
    api_key=os.environ["GROQ_API_KEY"],
    base_url="https://api.groq.com/openai/v1",
)


# ---------------------------------------------------------------
# Tools the model can use. They are executed by the phone app.
# params looks like {"name": ("type", "description")}
# ---------------------------------------------------------------
def make_tool(name, description, params=None, required=None):
    properties = {
        key: {"type": kind, "description": text}
        for key, (kind, text) in (params or {}).items()
    }
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {
                "type": "object",
                "properties": properties,
                "required": required or [],
            },
        },
    }


DELAY = ("integer", "seconds to wait before acting. Only use it if the user "
                    "asked to wait. Leave it out otherwise.")

TOOLS = [
    make_tool("set_alarm", "Set an alarm on the phone",
              {"time": ("string", "24-hour HH:MM")}, ["time"]),
    make_tool("create_note", "Save a note",
              {"text": ("string", "note text")}, ["text"]),
    make_tool("list_notes", "Read back all saved notes"),
    make_tool("delete_note", "Delete saved notes containing a phrase",
              {"query": ("string", "phrase to match")}, ["query"]),
    make_tool("create_event", "Add an event to the calendar",
              {"title": ("string", "event title"),
               "start": ("string", "start as YYYY-MM-DDTHH:MM"),
               "duration_minutes": ("integer", "length in minutes, default 60")},
              ["title", "start"]),
    make_tool("list_events", "List upcoming calendar events",
              {"days": ("integer", "days ahead, default 1")}),
    make_tool("set_reminder", "Schedule a reminder notification",
              {"text": ("string", "what to remind about"),
               "when": ("string", "YYYY-MM-DDTHH:MM")},
              ["text", "when"]),
    make_tool("open_app",
              "Open ANY app installed on the phone by its name (for example "
              "Instagram, Calculator, Camera, Settings) or open a web link. "
              "This is ALWAYS the first step when the user wants to do something "
              "inside a specific app.",
              {"name": ("string", "app name or https link")}, ["name"]),
    make_tool("close_app",
              "Close the currently open app and return to the home screen. "
              "Use this when the user wants to go back home or exit an app.",
              {}),
    make_tool("open_maps", "Search a place or start navigation in Maps",
              {"query": ("string", "place or address"),
               "navigate": ("boolean", "true to start navigation")},
              ["query"]),
    make_tool("read_screen",
              "Read the screen of the app that is currently open: its fields, "
              "buttons and text. Use it to discover what's on screen when you're "
              "unsure, or after opening an app to see the UI. Do NOT call it "
              "before every fill_field or tap_element — those tools read the "
              "screen internally.",
              {"delay_seconds": DELAY}),
    make_tool("fill_field",
              "Type text into a form field of the app that is currently open. "
              "Use the user's own words for the label (for example search, name, "
              "email, message, comment). For 'the field' or 'search field' the "
              "phone picks the right field itself. For 'type X', 'type in X', "
              "'enter X', or 'write X' with no field name, use label='search' "
              "so the phone chooses the current, search, or only field. "
              "Call it directly. If it fails, "
              "the error lists the fields on screen — retry with one of them.",
              {"label": ("string", "the field's name in the user's words, e.g. search"),
               "text": ("string", "the exact text to type"),
               "delay_seconds": DELAY},
              ["label", "text"]),
    make_tool("tap_element",
              "Tap a button or link in the app that is currently open, found "
              "by its label or text. Call it directly, including Send, Pay, "
              "Delete, Submit, Confirm, Post, Checkout, Install, and Sign Out "
              "buttons when the user explicitly requests the tap.",
              {"label": ("string", "the button's label, e.g. Next"),
               "delay_seconds": DELAY},
              ["label"]),
    make_tool("hold_element",
              "Long-press (tap and hold) a button or element in the app that is currently open. "
              "Use this for actions that require a long press (e.g., delete message, drag, context menu).",
              {"label": ("string", "the element's label, e.g. message"),
               "duration_ms": ("integer", "how long to hold in milliseconds, default 1000"),
               "delay_seconds": DELAY},
              ["label"]),
    make_tool("scroll",
              "Scroll the currently open app's scrollable content. "
              "Use this to scroll lists, feeds, chat history, etc. "
              "Direction: up, down, left, right. Amount: small, medium, large (default medium).",
              {"direction": ("string", "up, down, left, or right"),
               "amount": ("string", "small, medium, or large (default medium)"),
               "delay_seconds": DELAY},
              ["direction"]),
    make_tool("swipe",
              "Swipe/gesture on the screen. "
              "Use for navigation gestures: swipe_back (go back), swipe_home (go home), "
              "swipe_left, swipe_right, swipe_up, swipe_down. "
              "These are system-level gestures that work regardless of the app.",
              {"gesture": ("string", "swipe_back, swipe_home, swipe_left, swipe_right, swipe_up, swipe_down"),
               "delay_seconds": DELAY},
              ["gesture"]),
    make_tool("remove_from_recents",
              "Remove the currently open app (or a specific app) from the recent apps list. "
              "This effectively kills the app and removes it from the recents/overview screen. "
              "Use when the user wants to fully close an app.",
              {"package_name": ("string", "optional: specific app package name. If omitted, uses current app")}),
    make_tool("execute_screen_sequence",
              "Execute a SEQUENCE of screen control actions in order, all within "
              "the currently open app. Use this for multi-step tasks like "
              "messaging someone: open_app first, then call this with steps like "
              "[{\"action\": \"tap\", \"label\": \"Messages\"}, "
              "{\"action\": \"tap\", \"label\": \"Sushanth\"}, "
              "{\"action\": \"fill\", \"label\": \"message\", \"text\": \"Happy birthday\"}, "
              "{\"action\": \"tap\", \"label\": \"Send\"}]. "
              "Each step runs after the previous completes. Use delay_seconds "
              "on individual steps if the app needs time to load. "
              "Actions: \"tap\" (label, delay_seconds), \"fill\" (label, text, delay_seconds), "
              "\"hold\" (label, duration_ms, delay_seconds), \"scroll\" (direction, amount, delay_seconds), "
              "\"read\" (delay_seconds), \"wait\" (delay_seconds). "
              "Returns combined results or first failure.",
              {"steps": ("array", "array of action objects"), "stop_on_failure": ("boolean", "stop at first failure, default true")},
              ["steps"]),
    make_tool("flashlight", "Turn the flashlight on or off",
              {"on": ("boolean", "true for on, false for off")}, ["on"]),
    make_tool("get_battery", "Get battery level and charging state"),
    make_tool("copy_to_clipboard", "Copy text to the clipboard",
              {"text": ("string", "text to copy")}, ["text"]),
    make_tool("get_location", "Get the phone's current location"),
    make_tool("compose_sms", "Open a text message ready to send",
              {"number": ("string", "phone number"),
               "message": ("string", "message text")},
              ["number", "message"]),
    make_tool("make_call", "Call a person from the phone contacts",
              {"name": ("string", "contact name")}, ["name"]),
    make_tool("send_message", "Open a text message to a contact from the phone contacts",
              {"name": ("string", "contact name"),
               "message": ("string", "message text")},
              ["name", "message"]),
    make_tool("send_email", "Open the phone email composer for a recipient",
              {"recipient": ("string", "recipient email address"),
               "subject": ("string", "email subject"),
               "body": ("string", "email body")},
              ["recipient"]),
]

# No confirmation dialog: actions run immediately on the phone.
RISKY_TOOLS = set()

# FAST PATH: after these tools succeed we reply with the result right away,
# without asking the model again. (Lookup tools like list_notes, list_events,
# read_screen, get_battery and get_location still go back to the model.)
ACTION_TOOLS = {
    "set_alarm", "create_note", "delete_note", "create_event", "set_reminder",
    "open_app", "close_app", "open_maps", "flashlight", "copy_to_clipboard", "compose_sms",
    "make_call", "send_message",
    "send_email",
    "fill_field", "tap_element", "hold_element", "scroll", "swipe",
    "remove_from_recents", "execute_screen_sequence",
}


# ---------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------
def current_time_text():
    try:
        now = datetime.now(ZoneInfo(TIMEZONE))
    except Exception:
        now = datetime.now()
    return now.strftime("%Y-%m-%d %H:%M, %A")


def system_prompt():
    return (
        "You are a phone assistant that can perform MULTI-STEP tasks by chaining tools. "
        "Be brief. Reply in plain text only: no markdown, no asterisks. "
        f"Current date and time: {current_time_text()}. "
        "Convert relative times like 'tomorrow 5pm' into exact dates. "
        "If a required detail like a title, time, or number is missing, "
        "ask the user instead of guessing. "
        "Never claim an action is done unless a tool result in this turn says so. "
        "If a tool result starts with 'failed', say it failed and why in one "
        "short sentence; never claim it worked another way. "
        ""
        "=== MULTI-STEP TASK PLANNING ===\n"
        "When the user asks for something that requires multiple steps (e.g., "
        "'message happy birthday to Sushanth on Instagram'), you MUST:\n"
        "1. PLAN the sequence of tools needed\n"
        "2. ORDER them correctly based on dependencies\n"
        "3. EXECUTE them in order, using results to inform next steps\n"
        ""
        "=== TOOL ORDERING RULES ===\n"
        "- ALWAYS call open_app FIRST when targeting a specific app\n"
        "- After open_app, wait for the app to load (use delay_seconds or execute_screen_sequence with wait)\n"
        "- For screen actions in an app: prefer execute_screen_sequence for multi-step flows\n"
        "- Use read_screen ONLY when you genuinely don't know what's on screen\n"
        "- fill_field, tap_element, hold_element, scroll read the screen internally — no read_screen needed before them\n"
        ""
        "=== COMMON PATTERNS ===\n"
        "- \"message X to Y on App\": open_app(App) → execute_screen_sequence([tap Y, tap Messages/Chat, fill message, tap Send])\n"
        "- \"open App and do X\": open_app(App) → execute_screen_sequence([...])\n"
        "- \"search for X on App\": open_app(App) → fill_field(search, X) → tap_element(Search/Enter)\n"
        "- \"post X on App\": open_app(App) → execute_screen_sequence([tap Create/+, fill caption, tap Post])\n"
        "- \"go home\": close_app() or swipe(swipe_home)\n"
        "- \"go back\": swipe(swipe_back)\n"
        "- \"scroll down/up\": scroll(down/up)\n"
        "- \"long press X\": hold_element(X)\n"
        "- \"close app and remove from recents\": close_app() → remove_from_recents()\n"
        "- \"call Teja\": make_call(name='Teja')\n"
        "- \"send hello to Teja\": send_message(name='Teja', message='hello')\n"
        "- \"send this message to Teja\": send_message(name='Teja', message='this message')\n"
        "- \"send this email to someone@gmail.com\": send_email(recipient='someone@gmail.com', subject='Message', body='This email was created by Voice Assistant.')\n"
        ""
        "=== execute_screen_sequence ===\n"
        "Use this for any multi-step screen interaction. Steps run sequentially.\n"
        "Action types:\n"
        "  - tap(label, delay_seconds)\n"
        "  - fill(label, text, delay_seconds)\n"
        "  - hold(label, duration_ms, delay_seconds)  // long press\n"
        "  - scroll(direction, amount, delay_seconds)  // direction: up/down/left/right, amount: small/medium/large\n"
        "  - read(delay_seconds)\n"
        "  - wait(delay_seconds)\n"
        "Example: {\"steps\": [{\"action\":\"tap\",\"label\":\"Messages\"}, {\"action\":\"tap\",\"label\":\"Sushanth\"}, {\"action\":\"fill\",\"label\":\"message\",\"text\":\"Happy birthday\"}, {\"action\":\"tap\",\"label\":\"Send\"}], \"stop_on_failure\": true}\n"
        ""
        "=== NEW TOOLS ===\n"
        "- close_app(): closes current app, returns to home screen\n"
        "- hold_element(label, duration_ms=1000): long-press an element\n"
        "- scroll(direction, amount=medium): scroll a list/feed (up, down, left, right)\n"
        "- swipe(gesture): system gestures - swipe_back, swipe_home, swipe_left, swipe_right, swipe_up, swipe_down\n"
        "- remove_from_recents(package_name?): remove app from recent apps list\n"
        "- make_call(name): resolve a contact name and start a call\n"
        "- send_message(name, message): resolve a contact name and open the SMS composer\n"
        "- send_email(recipient, subject, body): open the email composer\n"
        ""
        "To type into a form field of the app that is open, call fill_field "
        "directly with the exact text and the label in the user's own words "
        "(for example 'search' or 'name'). When the user says 'type X', "
        "'type in X', 'enter X', or 'write X' without naming a field, use "
        "label='search'. The phone will prefer the currently focused field, "
        "then a search-looking field, or the only available field. "
        "Never ask the user for the exact "
        "label: the phone finds the right field. If fill_field fails, retry "
        "once with a label from the error message before answering. "
        "Do not call read_screen first. Never fill passwords, OTPs or card "
        "numbers. Only use delay_seconds if the user asked you to wait."
    )


def friendly(result):
    """Turn a tool result into a short sentence for the user."""
    if result == "denied by user":
        return "Okay, I won't do that."
    if result == "saved":
        return "Note saved."
    text = (result[:1].upper() + result[1:]) or "Done"
    return text if text.endswith((".", "!")) else text + "."


def trim_history(history):
    """Keep only recent messages, and always start from a user message."""
    if len(history) > MAX_HISTORY:
        del history[: len(history) - MAX_HISTORY]
    while history and history[0]["role"] != "user":
        history.pop(0)


async def ask_model(history, force_tool=False):
    """Call the model, retrying provider and tool-format failures."""
    for attempt in range(RATE_LIMIT_RETRIES):
        try:
            return await asyncio.wait_for(
                client.chat.completions.create(
                    model=MODEL,
                    messages=[{"role": "system", "content": system_prompt()}] + history,
                    tools=TOOLS,
                    tool_choice="required" if force_tool else "auto",
                    temperature=0,
                    max_tokens=MAX_TOKENS,
                ),
                timeout=MODEL_TIMEOUT_SECONDS,
            )
        except RateLimitError:
            if attempt + 1 >= RATE_LIMIT_RETRIES:
                raise
            await asyncio.sleep(RATE_LIMIT_RETRY_DELAY * (attempt + 1))
        except BadRequestError as error:
            if "tool_use_failed" in str(error) and attempt + 1 < RATE_LIMIT_RETRIES:
                continue
            raise


def to_history_entry(message):
    """Convert the model's reply into a message we can store."""
    entry = {"role": "assistant", "content": message.content or ""}
    if message.tool_calls:
        entry["tool_calls"] = [
            {
                "id": call.id,
                "type": "function",
                "function": {
                    "name": call.function.name,
                    "arguments": call.function.arguments or "{}",
                },
            }
            for call in message.tool_calls
        ]
    return entry


async def send_text(ws, text, request_id=None):
    """Show a message in the app. Ignore errors if the phone left."""
    try:
        await ws.send_json({
            "type": "assistant_message",
            "text": text,
            "request_id": request_id,
        })
    except Exception:
        pass


async def run_tool_call(call, call_phone, request_id):
    """Run one tool the model asked for, and return the result text."""
    try:
        args = json.loads(call.function.arguments or "{}")
    except Exception:
        return "failed: invalid arguments"
    if not isinstance(args, dict):
        args = {}
    result = await call_phone(call.function.name, args, request_id)
    return str(result)


# ---------------------------------------------------------------
# The agent loop: handles ONE user message
# ---------------------------------------------------------------
async def run_agent(ws, history, user_text, call_phone, request_id, cancelled_requests):
    trim_history(history)
    own_entries = []
    user_entry = {"role": "user", "content": user_text}
    history.append(user_entry)
    own_entries.append(user_entry)

    def discard_own_entries():
        if own_entries:
            history[:] = [
                entry for entry in history
                if not any(entry is own_entry for own_entry in own_entries)
            ]

    try:
        for _ in range(MAX_STEPS):
            if request_id in cancelled_requests:
                discard_own_entries()
                return
            response = await ask_model(history)
            message = response.choices[0].message

            # Sometimes the model returns nothing. Ask again and force a tool.
            if not message.tool_calls and not (message.content or "").strip():
                response = await ask_model(history, force_tool=True)
                message = response.choices[0].message

            assistant_entry = to_history_entry(message)
            history.append(assistant_entry)
            own_entries.append(assistant_entry)

            # No tool needed: this is the final answer.
            if not message.tool_calls:
                if request_id in cancelled_requests:
                    discard_own_entries()
                    return
                await send_text(
                    ws,
                    message.content or "Sorry, I couldn't do that.",
                    request_id,
                )
                return

            # Otherwise run each requested tool on the phone.
            results = []
            for call in message.tool_calls:
                if request_id in cancelled_requests:
                    discard_own_entries()
                    return
                result = await run_tool_call(call, call_phone, request_id)
                tool_entry = {
                    "role": "tool",
                    "tool_call_id": call.id,
                    "content": result,
                }
                history.append(tool_entry)
                own_entries.append(tool_entry)
                results.append((call.function.name, result))

            # FAST PATH: all tools were actions and all worked, so reply now.
            if all(
                name in ACTION_TOOLS and not result.startswith("failed")
                for name, result in results
            ):
                reply = " ".join(friendly(result) for _, result in results)
                reply_entry = {"role": "assistant", "content": reply}
                history.append(reply_entry)
                own_entries.append(reply_entry)
                await send_text(ws, reply, request_id)
                return

        await send_text(ws, "Too many steps, stopping.", request_id)

    except RateLimitError:
        discard_own_entries()
        await send_text(ws, "Rate limit reached. Try again in a minute.", request_id)
    except asyncio.CancelledError:
        discard_own_entries()
        return
    except Exception as error:
        print("agent error:", repr(error))
        discard_own_entries()
        await send_text(
            ws,
            f"Server error: {type(error).__name__} {error}",
            request_id,
        )


# ---------------------------------------------------------------
# Web server
# ---------------------------------------------------------------
app = FastAPI()


@app.get("/")
async def health_check():
    return {"ok": True}


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket, token: str = ""):
    # Only allow the app that knows the secret token.
    if not secrets.compare_digest(token, APP_TOKEN):
        await ws.close(code=1008)
        return
    await ws.accept()

    inbox = asyncio.Queue()  # user messages waiting to be handled
    waiting = {}             # tool request id -> future that holds its result
    active_agent_task = None
    cancelled_requests = set()

    async def read_from_phone():
        """Runs in the background and sorts incoming messages."""
        try:
            while True:
                data = await ws.receive_json()
                if data.get("type") == "tool_result":
                    future = waiting.pop(data.get("id"), None)
                    if future and not future.done():
                        future.set_result(data.get("result"))
                elif data.get("type") == "user_message":
                    await inbox.put({
                        "type": "user_message",
                        "text": data.get("text", ""),
                        "request_id": data.get("request_id"),
                    })
                elif data.get("type") == "cancel_request":
                    request_id = data.get("request_id")
                    await inbox.put({
                        "type": "cancel_request",
                        "request_id": request_id,
                    })
        except Exception:
            pass  # the phone disconnected
        finally:
            for future in waiting.values():
                if not future.done():
                    future.set_result("failed: phone disconnected")
            await inbox.put(None)  # tells the main loop to stop

    async def call_phone(tool_name, args, client_request_id=None):
        """Ask the phone to run a tool and wait for its answer."""
        tool_request_id = str(uuid.uuid4())
        future = asyncio.get_running_loop().create_future()
        waiting[tool_request_id] = future
        await ws.send_json({
            "type": "tool_request",
            "id": tool_request_id,
            "tool": tool_name,
            "args": args,
            "needs_approval": tool_name in RISKY_TOOLS,
            "request_id": client_request_id,
        })
        try:
            return await asyncio.wait_for(future, timeout=120)
        except asyncio.TimeoutError:
            waiting.pop(tool_request_id, None)
            return "failed: phone did not respond"

    history = []
    async def heartbeat():
        while True:
            await asyncio.sleep(20)
            try:
                await ws.send_json({"type": "ping"})
            except Exception:
                break

    reader_task = asyncio.create_task(read_from_phone())
    heartbeat_task = asyncio.create_task(heartbeat())
    try:
        while True:
            item = await inbox.get()
            if item is None:
                break
            if item.get("type") == "cancel_request":
                request_id = item.get("request_id")
                if request_id:
                    cancelled_requests.add(request_id)
                if active_agent_task and not active_agent_task.done():
                    active_agent_task.cancel()
                for future in waiting.values():
                    if not future.done():
                        future.set_result("cancelled by user")
                waiting.clear()
                continue
            request_id = item.get("request_id")
            if active_agent_task and not active_agent_task.done():
                active_agent_task.cancel()
            active_agent_task = asyncio.create_task(
                run_agent(
                    ws,
                    history,
                    item.get("text", ""),
                    call_phone,
                    request_id,
                    cancelled_requests,
                )
            )
    finally:
        if active_agent_task and not active_agent_task.done():
            active_agent_task.cancel()
        reader_task.cancel()
        heartbeat_task.cancel()