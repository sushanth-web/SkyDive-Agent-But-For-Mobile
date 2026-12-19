import { useEffect, useRef, useState, useCallback } from "react";
import {
  View,
  Text,
  TextInput,
  FlatList,
  Pressable,
  Alert,
  AppState,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Speech from "expo-speech";
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from "expo-speech-recognition";
import { runTool, registerTorch } from "./tools";
import { parseQuickCommand } from "./quick";
import * as ScreenControl from "./modules/screen-control";

// Where your server is. CHANGE THIS before you build:
// replace YOUR_LAPTOP_IP with the IPv4 address from `ipconfig`,
// and YOUR_APP_TOKEN with the APP_TOKEN from backend\.env
// In the cloud it would look like: wss://YOUR-APP.onrender.com/ws?token=YOUR_APP_TOKEN
const SERVER_URL = "ws://192.168.0.129:8765/ws?token=change-me";

// Language for the in-app mic. If it gives a language error, try "en-US".
// (The floating mic's language is set at the top of ScreenControlService.kt.)
const VOICE_LANGUAGE = "en-IN";

// Example commands shown before you send your first message.
const SUGGESTIONS = ["What's my battery?", "Set an alarm for 6 am", "Save a note: buy milk"];

// Quick commands that must ask "Allow?" first.
const QUICK_NEEDS_APPROVAL = new Set(["set_alarm"]);

// Text shown on the floating bubble while a tool is running.
const WORKING_TEXT: Record<string, string> = {
  read_screen: "Reading the screen...",
  fill_field: "Filling the field...",
  tap_element: "Tapping...",
  open_app: "Opening the app...",
  execute_screen_sequence: "Running sequence...",
  scroll: "Scrolling...",
  swipe: "Swiping...",
  hold_element: "Holding...",
  close_app: "Closing app...",
  remove_from_recents: "Removing from recents...",
};

type ChatMessage = { id: number; who: "you" | "ai" | "tool"; text: string };

const colors = {
  background: "#0F1115",
  surface: "#1A1D24",
  aiBubble: "#232733",
  myBubble: "#2563EB",
  text: "#E8EAF0",
  mutedText: "#8B93A7",
  green: "#22C55E",
  red: "#EF4444",
};

// Updates the floating bubble. It does nothing if the bubble isn't on.
function bubble(state: ScreenControl.BubbleState, text: string) {
  try {
    ScreenControl.setBubbleStatus(state, text);
  } catch {
    // the bubble is optional
  }
}

// What to show on the bubble after a tool finished.
function summarize(tool: string, result: string): { state: ScreenControl.BubbleState; text: string } {
  if (result.startsWith("failed")) {
    return { state: "error", text: result.replace(/^failed:\s*/, "") };
  }
  if (tool === "read_screen") return { state: "done", text: "Finished reading the screen" };
  if (tool === "close_app") return { state: "done", text: "Closed app, back home" };
  if (tool === "remove_from_recents") return { state: "done", text: "Removed from recents" };
  if (tool === "swipe") return { state: "done", text: "Swipe completed" };
  if (tool === "scroll") return { state: "done", text: "Scrolled" };
  if (tool === "hold_element") return { state: "done", text: "Long press completed" };
  return { state: "done", text: result };
}

// Shows a Yes/No question.
// Over another app, the question appears on the floating bubble instead.
function askUser(title: string, body: string): Promise<boolean> {
  if (AppState.currentState !== "active") {
    return ScreenControl.askApproval(`${title}\n${body}`);
  }
  return new Promise((resolve) => {
    Alert.alert(
      title,
      body,
      [
        { text: "No", style: "cancel", onPress: () => resolve(false) },
        { text: "Yes", onPress: () => resolve(true) },
      ],
      { cancelable: false }
    );
  });
}

// "alarm set for 17:00" -> "Alarm set for 17:00."
function sentence(text: string): string {
  const capitalized = text.charAt(0).toUpperCase() + text.slice(1);
  return capitalized.endsWith(".") ? capitalized : capitalized + ".";
}

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [connected, setConnected] = useState(false);
  const [waiting, setWaiting] = useState(0); // messages still waiting for a reply
  const [listening, setListening] = useState(false);
  const [speakOn, setSpeakOn] = useState(true); // read replies out loud
  const [bubbleOn, setBubbleOn] = useState(false); // floating mic over other apps
  const [torchOn, setTorchOn] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const socket = useRef<WebSocket | null>(null);
  const listRef = useRef<FlatList<ChatMessage>>(null);
  const nextId = useRef(0);
  const speakOnRef = useRef(true); // same as speakOn, but readable inside the socket handler
  const sendTextRef = useRef<(text: string) => void>(() => {});
  const abortControllerRef = useRef<AbortController | null>(null); // for cancelling in-flight requests
  const activeRequestIdRef = useRef<string | null>(null);

  const addMessage = useCallback((who: ChatMessage["who"], text: string) => {
    const id = nextId.current++;
    setMessages((old) => [...old, { id, who, text }]);
  }, []);

  // Cancel any in-flight request (tool execution or AI response)
  const cancelCurrentRequest = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const requestId = activeRequestIdRef.current;
    activeRequestIdRef.current = null;
    const ws = socket.current;
    if (requestId && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "cancel_request", request_id: requestId }));
    }
    // Stop any ongoing speech
    Speech.stop();
    // Reset waiting state
    setWaiting(0);
    // Reset bubble
    bubble("idle", "");
  }, []);

  // Shows an assistant reply, reads it out loud, and shows it on the bubble.
  const say = useCallback((text: string) => {
    const clean = text.replace(/\*\*/g, "").replace(/`/g, ""); // remove markdown marks
    addMessage("ai", clean);
    bubble("done", clean);
    if (speakOnRef.current) Speech.speak(clean);
  }, [addMessage]);

  // ---------- Connection to the server ----------

  const connect = useCallback(() => {
    const ws = new WebSocket(SERVER_URL);
    socket.current = ws;

    ws.onopen = () => setConnected(true);
    ws.onerror = (e: any) => addMessage("tool", "error: " + (e?.message ?? "unknown"));
    ws.onclose = (e) => {
      setConnected(false);
      setWaiting(0);
      addMessage("tool", "disconnected (code " + e.code + ")");
    };

    ws.onmessage = async (event) => {
      const message = JSON.parse(event.data);
      const requestId = message.request_id;
      if (requestId && activeRequestIdRef.current !== requestId) return;

      if (message.type === "assistant_message") {
        say(message.text);
        setWaiting((n) => Math.max(0, n - 1));
        activeRequestIdRef.current = null;
        abortControllerRef.current = null;
      }

      if (message.type === "tool_request") {
        // Check if request was cancelled
        if (abortControllerRef.current?.signal.aborted) {
          ws.send(JSON.stringify({
            type: "tool_result",
            id: message.id,
            request_id: message.request_id,
            result: "cancelled by user",
          }));
          return;
        }

        bubble("working", WORKING_TEXT[message.tool] ?? "Working...");

        // Risky tools need your approval first.
        let result: string;
        const approved =
          !message.needs_approval ||
          (await askUser("Allow action?", `${message.tool}\n${JSON.stringify(message.args)}`));

        if (approved) {
          result = await runTool(message.tool, message.args);
        } else {
          result = "denied by user";
        }

        // Check again before sending result
        if (abortControllerRef.current?.signal.aborted) {
          ws.send(JSON.stringify({
            type: "tool_result",
            id: message.id,
            request_id: message.request_id,
            result: "cancelled by user",
          }));
          return;
        }

        // Send the result back so the server can continue.
        ws.send(JSON.stringify({
          type: "tool_result",
          id: message.id,
          request_id: message.request_id,
          result,
        }));
        addMessage("tool", `${message.tool}: ${result}`);

        const outcome = summarize(message.tool, result);
        bubble(outcome.state, outcome.text);
      }
    };
  }, [addMessage, say]);

  // Connect once, when the app starts.
  useEffect(() => {
    connect();
    return () => socket.current?.close();
  }, [connect]);

  // ---------- Flashlight (uses a tiny hidden camera view, see below) ----------

  useEffect(() => {
    if (cameraPermission && !cameraPermission.granted) requestCameraPermission();
    registerTorch((on) => {
      if (!cameraPermission?.granted) return false;
      setTorchOn(on);
      return true;
    });
  }, [cameraPermission, requestCameraPermission]);

  // ---------- Sending messages ----------

  // Runs simple commands right on the phone (instant, no server, no AI).
  // Returns true if it handled the message.
  const runQuickCommand = useCallback(async (text: string): Promise<boolean> => {
    const quick = parseQuickCommand(text);
    if (!quick) return false;

    if (QUICK_NEEDS_APPROVAL.has(quick.tool)) {
      const approved = await askUser(
        "Allow action?",
        `${quick.tool}\n${JSON.stringify(quick.args)}`
      );
      if (!approved) {
        say("Okay, cancelled.");
        return true;
      }
    }

    bubble("working", WORKING_TEXT[quick.tool] ?? "Working...");
    const result = await runTool(quick.tool, quick.args);
    if (result.startsWith("failed")) return false; // let the AI handle it

    addMessage("tool", `${quick.tool}: ${result}`);
    say(quick.intro ? `${quick.intro} ${result}.` : sentence(result));
    return true;
  }, [addMessage, say]);

  const sendText = useCallback(async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    addMessage("you", clean);

    // Cancel any previous in-flight request
    cancelCurrentRequest();

    // Create new abort controller for this request
    const controller = new AbortController();
    abortControllerRef.current = controller;
    activeRequestIdRef.current = null;

    // 1) Simple commands run on the phone right away.
    if (await runQuickCommand(clean)) {
      abortControllerRef.current = null;
      return;
    }

    // 2) Everything else goes to the AI server.
    const ws = socket.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      addMessage("tool", "not connected to the server");
      bubble("error", "Not connected to the server");
      abortControllerRef.current = null;
      return;
    }
    bubble("thinking", "Thinking...");
    const requestId = `${Date.now()}-${++nextId.current}`;
    activeRequestIdRef.current = requestId;
    ws.send(JSON.stringify({ type: "user_message", text: clean, request_id: requestId }));
    setWaiting((n) => n + 1);

    // Clean up abort controller when request completes (handled by assistant_message)
  }, [addMessage, cancelCurrentRequest, runQuickCommand]);
  useEffect(() => {
    sendTextRef.current = sendText;
  }, [sendText, cancelCurrentRequest]);

  const sendTypedMessage = () => {
    sendText(input);
    setInput("");
  };

  // ---------- Floating mic (works over any app) ----------

  // Words spoken into the floating mic arrive here.
  useEffect(() => {
    return ScreenControl.onVoiceCommand((text) => sendTextRef.current(text));
  }, []);

  // Is the bubble already on from earlier?
  useEffect(() => {
    const timeout = setTimeout(() => {
      try {
        setBubbleOn(ScreenControl.isBubbleOn());
      } catch {
        // module not ready yet
      }
    }, 0);
    return () => clearTimeout(timeout);
  }, []);

  const toggleBubble = async () => {
    if (bubbleOn) {
      ScreenControl.stopFloatingMic();
      setBubbleOn(false);
      return;
    }
    if (!ScreenControl.isEnabled()) {
      ScreenControl.openAccessibilitySettings();
      addMessage(
        "tool",
        "Turn on 'Voice Assistant Screen Control' in Accessibility, then tap Floating mic again"
      );
      return;
    }
    const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!permission.granted) {
      addMessage("tool", "microphone permission denied");
      return;
    }
    const result = ScreenControl.startFloatingMic();
    if (result === "ok") {
      setBubbleOn(true);
      addMessage("tool", "floating mic is on: open any app, tap the blue mic and speak");
    } else {
      addMessage("tool", result);
    }
  };

  // ---------- Voice input inside this app ----------

  useSpeechRecognitionEvent("start", () => setListening(true));
  useSpeechRecognitionEvent("end", () => setListening(false));

  useSpeechRecognitionEvent("result", (event) => {
    const text = event.results[0]?.transcript ?? "";
    if (event.isFinal) {
      setInput("");
      sendText(text); // send automatically when you stop talking
    } else {
      setInput(text); // show what you're saying while you speak
    }
  });

  useSpeechRecognitionEvent("error", (event) => {
    // "no-speech" just means you didn't say anything, so we ignore it.
    if (event.error !== "no-speech" && event.error !== "aborted") {
      addMessage("tool", `microphone error: ${event.message || event.error}`);
    }
  });

  const toggleMic = async () => {
    if (listening) {
      ExpoSpeechRecognitionModule.stop();
      return;
    }
    // Cancel any ongoing request when starting new voice input
    cancelCurrentRequest();

    const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!permission.granted) {
      addMessage("tool", "microphone permission denied");
      return;
    }
    Speech.stop(); // don't let the assistant's voice be picked up by the mic
    setInput("");
    ExpoSpeechRecognitionModule.start({
      lang: VOICE_LANGUAGE,
      interimResults: true,
      continuous: false,
    });
  };

  // ---------- Spoken replies on/off ----------

  const toggleSpeak = () => {
    const next = !speakOnRef.current;
    speakOnRef.current = next;
    setSpeakOn(next);
    if (!next) Speech.stop();
  };

  // ---------- Screen ----------

  const renderMessage = ({ item }: { item: ChatMessage }) => {
    // Tool results and status updates appear as small centered chips.
    if (item.who === "tool") {
      return (
        <View style={styles.chip}>
          <Text style={styles.chipText}>{item.text}</Text>
        </View>
      );
    }
    const isMine = item.who === "you";
    return (
      <View style={[styles.bubble, isMine ? styles.myBubble : styles.aiBubble]}>
        <Text style={styles.bubbleText}>{item.text}</Text>
      </View>
    );
  };

  const hasSentMessage = messages.some((m) => m.who === "you");
  const canSend = input.trim().length > 0;

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <StatusBar style="light" />

      {/* Hidden 1px camera, only used to turn the flashlight on and off */}
      {cameraPermission?.granted && (
        <CameraView style={styles.hiddenCamera} facing="back" enableTorch={torchOn} />
      )}

      {/* Top bar: title, connection status, floating mic switch, voice replies switch */}
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Assistant</Text>
          <Pressable
            style={styles.statusRow}
            onPress={() => {
              if (!connected) connect();
            }}
          >
            <View style={[styles.dot, { backgroundColor: connected ? colors.green : colors.red }]} />
            <Text style={styles.statusText}>
              {connected ? "Connected" : "Offline - tap to reconnect"}
            </Text>
          </Pressable>
        </View>

        <View style={styles.headerButtons}>
          <Pressable
            style={[styles.pill, bubbleOn && { backgroundColor: colors.myBubble }]}
            onPress={toggleBubble}
          >
            <Text style={styles.pillText}>{bubbleOn ? "Floating mic: on" : "Floating mic: off"}</Text>
          </Pressable>
          <Pressable style={styles.roundButton} onPress={toggleSpeak}>
            <Text style={styles.buttonIcon}>{speakOn ? "🔊" : "🔇"}</Text>
          </Pressable>
        </View>
      </View>

      {/* Chat */}
      <FlatList
        ref={listRef}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        data={messages}
        keyExtractor={(item: ChatMessage) => String(item.id)}
        renderItem={renderMessage}
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
        ListFooterComponent={
          waiting > 0 ? <Text style={styles.thinking}>Thinking...</Text> : undefined
        }
      />

      {/* Example commands, shown until you send your first message */}
      {!hasSentMessage && (
        <View style={styles.suggestionRow}>
          {SUGGESTIONS.map((text) => (
            <Pressable key={text} style={styles.suggestion} onPress={() => sendText(text)}>
              <Text style={styles.suggestionText}>{text}</Text>
            </Pressable>
          ))}
        </View>
      )}

      {/* Input bar: text box, mic button, send button */}
      <View style={styles.inputBar}>
        <TextInput
          style={styles.input}
          value={input}
          onChangeText={setInput}
          placeholder={listening ? "Listening..." : "Message"}
          placeholderTextColor={colors.mutedText}
          multiline
          onSubmitEditing={sendTypedMessage}
        />
        <Pressable
          style={[styles.roundButton, listening && { backgroundColor: colors.red }]}
          onPress={toggleMic}
        >
          <Text style={styles.buttonIcon}>{listening ? "■" : "🎤"}</Text>
        </Pressable>
        <Pressable
          style={[styles.roundButton, { backgroundColor: canSend ? colors.myBubble : colors.surface }]}
          onPress={sendTypedMessage}
          disabled={!canSend}
        >
          <Text style={styles.buttonIcon}>↑</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  hiddenCamera: { width: 1, height: 1, position: "absolute" },

  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingTop: 56,
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  headerButtons: { flexDirection: "row", alignItems: "center" },
  title: { color: colors.text, fontSize: 22, fontWeight: "700" },
  statusRow: { flexDirection: "row", alignItems: "center", marginTop: 4 },
  dot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
  statusText: { color: colors.mutedText, fontSize: 13 },

  pill: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  pillText: { color: colors.text, fontSize: 12 },

  list: { flex: 1 },
  listContent: { paddingHorizontal: 16, paddingVertical: 8 },

  bubble: {
    maxWidth: "85%",
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 18,
    marginVertical: 4,
  },
  myBubble: { alignSelf: "flex-end", backgroundColor: colors.myBubble },
  aiBubble: { alignSelf: "flex-start", backgroundColor: colors.aiBubble },
  bubbleText: { color: colors.text, fontSize: 16, lineHeight: 22 },

  chip: {
    alignSelf: "center",
    backgroundColor: colors.surface,
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 12,
    marginVertical: 4,
    maxWidth: "95%",
  },
  chipText: { color: colors.mutedText, fontSize: 12 },
  thinking: { color: colors.mutedText, marginVertical: 8, marginLeft: 4 },

  suggestionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  suggestion: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginRight: 8,
    marginBottom: 8,
  },
  suggestionText: { color: colors.text, fontSize: 13 },

  inputBar: {
    flexDirection: "row",
    alignItems: "flex-end",
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 24,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    backgroundColor: colors.surface,
    color: colors.text,
    fontSize: 16,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginRight: 8,
  },
  roundButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 4,
  },
  buttonIcon: { color: colors.text, fontSize: 20 },
});