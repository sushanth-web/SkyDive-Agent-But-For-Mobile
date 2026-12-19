package expo.modules.screencontrol

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.ImageView
import kotlin.math.abs

// One thing found on the screen.
class ScreenItem(
  val kind: String,   // "field", "password", "button" or "text"
  val label: String,  // what it is called
  val value: String,  // the text inside a field ("" if empty)
  val node: AccessibilityNodeInfo
)

// Language used by the floating mic. If it fails, try "en-US".
private const val VOICE_LANGUAGE = "en-IN"

// Bubble colors
private const val COLOR_IDLE = "#2563EB"      // blue
private const val COLOR_LISTENING = "#EF4444" // red
private const val COLOR_WORKING = "#F59E0B"   // amber
private const val COLOR_DONE = "#22C55E"      // green
private const val COLOR_ERROR = "#B91C1C"     // dark red

// Buttons with these words are never pressed. The user must tap them.
private val SENSITIVE_WORDS = listOf(
  "pay", "send", "submit", "buy", "order", "purchase", "confirm", "delete",
  "remove", "transfer", "post", "checkout", "install", "uninstall",
  "sign out", "log out"
)

// Words ignored when matching a spoken field name ("the search field" -> "search").
private val IGNORED_WORDS = setOf("the", "field", "box", "bar", "input", "text")

// Words that don't name a particular field ("the search field", "this box").
private val GENERIC_WORDS = setOf(
  "search", "field", "box", "bar", "input", "text", "textbox", "query",
  "find", "type", "here", "it", "this", "that", "the", "a", "entry", "screen"
)

class ScreenControlService : AccessibilityService() {

  companion object {
    // Set while the service is switched on in Android settings.
    var instance: ScreenControlService? = null

    // Called with the words you said into the floating mic.
    var commandListener: ((String) -> Unit)? = null
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private var windowManager: WindowManager? = null
  private var bubbleContainer: LinearLayout? = null
  private var bubbleButton: ImageView? = null
  private var statusLabel: TextView? = null
  private var bubbleParams: WindowManager.LayoutParams? = null
  private var recognizer: SpeechRecognizer? = null
  private var isListening = false
  private var wakeWordMode = false
  private var lastMicTapAt = 0L

  // A few seconds after a result, the bubble goes back to normal.
  private val resetBubble = Runnable {
    statusLabel?.visibility = View.GONE
    paint(COLOR_IDLE)
  }

  override fun onServiceConnected() {
    super.onServiceConnected()
    instance = this
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    // We only look at the screen when asked, so nothing to do here.
  }

  override fun onInterrupt() {}

  override fun onUnbind(intent: Intent?): Boolean {
    instance = null
    hideBubble()
    stopService(Intent(this, MicForegroundService::class.java))
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    instance = null
    hideBubble()
    super.onDestroy()
  }

  // =====================================================
  // Part 1: reading the screen, filling fields, tapping
  // =====================================================

  // Lists what is on the screen.
  fun describeScreen(): String {
    val root = activeRoot() ?: return cannotRead()
    ownAppMessage(root)?.let { return it }

    val items = collectItems(root)
    if (items.isEmpty()) {
      return "failed: nothing readable on screen (app: ${root.packageName}). " +
        "Wait until the other app has fully opened, then try again."
    }

    val lines = items.take(80).map { item ->
      when (item.kind) {
        "password" -> "[password field] ${item.label} (hidden)"
        "field" ->
          if (item.value.isEmpty()) "[field] ${item.label} (empty)"
          else "[field] ${item.label} = \"${item.value.take(60)}\""
        "button" -> "[button] ${item.label}"
        else -> "[text] ${item.label}"
      }
    }
    return "App: ${root.packageName}\n" + lines.joinToString("\n")
  }

  // Types text into a field. "search field" or "the field" still work:
  // the phone picks the field you most likely mean.
  fun fillField(label: String, text: String): String {
    val root = activeRoot() ?: return cannotRead()
    ownAppMessage(root)?.let { return it }

    val generic = isGenericLabel(label)

    // Fastest: the field the keyboard is open on right now. No screen reading needed.
    if (generic) {
      val wantsSearch = label.lowercase().split(Regex("[^a-z0-9]+"))
        .any { it in setOf("search", "find", "query") }
      if (wantsSearch) {
        val fields = collectItems(root).filter { it.kind == "field" }
        val searchFields = fields.filter { field ->
          val name = field.label.lowercase()
          name.contains("search") ||
            name.contains("find") ||
            name.contains("query") ||
            name.contains("url") ||
            name.contains("address")
        }
        if (searchFields.size == 1) {
          return typeInto(searchFields[0].node, text, "\"${searchFields[0].label}\"")
        }
        if (searchFields.size > 1) {
          val guess = guessField(searchFields)
          return typeInto(guess.node, text, "\"${guess.label}\"")
        }
      }

      val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
      if (focused != null && isTextField(focused) && !focused.isPassword) {
        return typeInto(focused, text, "the field you are typing in")
      }
    }

    // Read the screen. If no field is found, read again including hidden parts.
    var items = collectItems(root)
    if (items.none { it.kind == "field" }) items = collectItems(root, false)
    val fields = items.filter { it.kind == "field" }
    if (fields.isEmpty()) {
      return "failed: no text field found on this screen (app: ${root.packageName})"
    }

    var matches = findMatches(fields, label)
    if (matches.isEmpty() && generic) matches = listOf(guessField(fields))
    if (matches.size > 1 && generic) matches = listOf(guessField(matches))

    if (matches.isEmpty()) {
      if (findMatches(items.filter { it.kind == "password" }, label).isNotEmpty()) {
        return "failed: I don't fill in password fields"
      }
      return "failed: no field matches \"$label\". Fields on screen: ${names(fields)}"
    }
    if (matches.size > 1) {
      return "failed: several fields match \"$label\": ${names(matches)}. Ask the user which one."
    }
    return typeInto(matches[0].node, text, "\"${matches[0].label}\"")
  }

  // Taps the button with this label.
  fun tapElement(label: String): String {
    val root = activeRoot() ?: return cannotRead()
    ownAppMessage(root)?.let { return it }

    val buttons = collectItems(root).filter { it.kind == "button" }
    val matches = findMatches(buttons, label)

    if (matches.isEmpty()) {
      return "failed: no button matches \"$label\". Buttons on screen: ${names(buttons)}"
    }
    if (matches.size > 1) {
      return "failed: several buttons match \"$label\": ${names(matches)}. Ask the user which one."
    }

    val button = matches[0]
    if (isSensitive(button.label)) {
      return "failed: \"${button.label}\" looks like a sensitive button (send, pay, delete, submit...), " +
        "so I won't press it. Ask the user to tap it themselves."
    }

    return if (button.node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) "tapped \"${button.label}\""
    else "failed: could not tap \"${button.label}\""
  }

  // Long-press (tap and hold) an element.
  fun holdElement(label: String, durationMs: Int): String {
    val root = activeRoot() ?: return cannotRead()
    ownAppMessage(root)?.let { return it }

    val clickables = collectItems(root).filter { it.kind == "button" || it.kind == "field" || it.kind == "text" }
    val matches = findMatches(clickables, label)

    if (matches.isEmpty()) {
      return "failed: no element matches \"$label\". Elements on screen: ${names(clickables)}"
    }
    if (matches.size > 1) {
      return "failed: several elements match \"$label\": ${names(matches)}. Ask the user which one."
    }

    val element = matches[0]
    if (isSensitive(element.label)) {
      return "failed: \"${element.label}\" looks like a sensitive element, so I won't long-press it. Ask the user to do it themselves."
    }

    return if (element.node.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)) "held \"${element.label}\" for ${durationMs}ms"
    else "failed: could not long-press \"${element.label}\""
  }

  // Scroll in a direction.
  fun scroll(direction: String, amount: String): String {
    val root = activeRoot() ?: return cannotRead()
    ownAppMessage(root)?.let { return it }

    val scrollables = collectItems(root).filter { it.node.isScrollable }
    if (scrollables.isEmpty()) {
      // Try to find any scrollable ancestor
      val scrollableNode = findScrollableNode(root)
      if (scrollableNode == null) {
        return "failed: no scrollable content found on screen"
      }
      return performScroll(scrollableNode, direction, amount)
    }

    // Use the first scrollable element
    return performScroll(scrollables[0].node, direction, amount)
  }

  private fun findScrollableNode(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
    if (node == null) return null
    if (node.isScrollable) return node
    for (i in 0 until node.childCount) {
      val found = findScrollableNode(node.getChild(i))
      if (found != null) return found
    }
    return null
  }

  private fun performScroll(node: AccessibilityNodeInfo, direction: String, amount: String): String {
    val action = when (direction.lowercase()) {
      "down" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
      "up" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
      "left" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
      "right" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
      else -> return "failed: invalid direction \"$direction\". Use up, down, left, or right."
    }

    val repeatCount = when (amount.lowercase()) {
      "small", "little" -> 1
      "large", "big" -> 4
      else -> 2
    }
    var worked = false
    repeat(repeatCount) {
      if (node.performAction(action)) worked = true
      else return@repeat
    }
    return if (worked) "scrolled $direction ($amount)"
    else "failed: could not scroll $direction"
  }

  // System-level swipe gestures.
  // System-level swipe gestures.
  fun swipe(gesture: String): String {
    return when (gesture) {
      "swipe_back" -> {
        if (performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK))
          "swiped back"
        else
          "failed: could not swipe back"
      }

      "swipe_home" -> {
        if (performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME))
          "swiped home"
        else
          "failed: could not swipe home"
      }

      "swipe_left" ->
        "swipe_left: use scroll with direction=left for in-app horizontal scroll"

      "swipe_right" ->
        "swipe_right: use scroll with direction=right for in-app horizontal scroll"

      "swipe_up" -> {
        if (performGlobalAction(AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS))
          "opened notifications"
        else
          "failed: could not open notifications"
      }

      "swipe_down" -> {
        if (performGlobalAction(AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS))
          "opened quick settings"
        else
          "failed: could not open quick settings"
      }

      else -> "failed: unknown gesture \"$gesture\". Use swipe_back, swipe_home, swipe_up, swipe_down."
    }
  }

  // Remove app from recents (overview screen).
  // Remove app from recents.
  fun removeFromRecents(packageName: String?): String {
    return "failed: removing apps from recents is not supported through this service"
  }

  // Close the current app and return to home screen.
  // Close the current app and return to home screen.
  fun closeApp(): String {
    val result = performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)

    return if (result) {
      "closed app, returned to home screen"
    } else {
      "failed: could not return to home screen"
    }
  }

  // Puts the text into a field. Some fields need a tap first, so we retry once.
  private fun typeInto(node: AccessibilityNodeInfo, text: String, name: String): String {
    val arguments = Bundle()
    arguments.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
    node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
    var worked = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)
    if (!worked) {
      node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
      worked = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)
    }
    return if (worked) "filled $name" else "failed: $name did not accept the text"
  }

  // "search", "search field", "the field", "text box"... any name that doesn't point at one field.
  private fun isGenericLabel(label: String): Boolean {
    val words = label.lowercase().split(Regex("[^a-z0-9]+")).filter { it.isNotEmpty() }
    return words.isEmpty() || words.all { it in GENERIC_WORDS }
  }

  // Picks the most likely field: the focused one, then a search-looking one, then the first.
  private fun guessField(fields: List<ScreenItem>): ScreenItem {
    val searchWords = listOf(
      "search", "find", "ask", "query", "url", "address",
      "where", "location", "destination", "website"
    )
    val focused = fields.firstOrNull { it.node.isFocused }
    if (focused != null) return focused

    val searchField = fields.firstOrNull { field ->
      val label = field.label.lowercase()
      searchWords.any { label.contains(it) }
    }
    if (searchField != null) return searchField

    val onlyField = if (fields.size == 1) fields[0] else null
    if (onlyField != null) return onlyField

    val likelyField = fields.firstOrNull { field ->
      val label = field.label.lowercase()
      listOf("name", "email", "phone", "message", "comment", "caption")
        .any { label.contains(it) }
    }
    return likelyField ?: fields[0]
  }

  // =====================================================
  // Part 2: the floating mic bubble
  // =====================================================

  fun isBubbleShown(): Boolean = bubbleContainer != null

  // Draws the draggable mic bubble on top of every app.
  fun showBubble() {
    mainHandler.post {
      if (bubbleContainer != null) return@post
      val wm = getSystemService(WINDOW_SERVICE) as WindowManager
      windowManager = wm

      // The round mic button
      val button = ImageView(this)
      button.setImageResource(R.drawable.ic_modern_mic)
      button.scaleType = android.widget.ImageView.ScaleType.CENTER_INSIDE
      button.setPadding(dp(14), dp(14), dp(14), dp(14))
      button.layoutParams = LinearLayout.LayoutParams(dp(56), dp(56))

      // The small text next to it (what you said, progress, results)
      val label = TextView(this)
      label.setTextColor(Color.WHITE)
      label.textSize = 14f
      label.maxLines = 3
      label.maxWidth = dp(240)
      label.setPadding(dp(12), dp(8), dp(12), dp(8))
      label.visibility = View.GONE
      val labelBackground = GradientDrawable()
      labelBackground.cornerRadius = dp(14).toFloat()
      labelBackground.setColor(Color.parseColor("#E61F2937"))
      label.background = labelBackground
      val labelParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      )
      labelParams.leftMargin = dp(8)
      label.layoutParams = labelParams

      val container = LinearLayout(this)
      container.orientation = LinearLayout.HORIZONTAL
      container.gravity = Gravity.CENTER_VERTICAL
      container.addView(button)
      container.addView(label)

      // Not focusable, so it never steals the keyboard from the other app.
      val params = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
        PixelFormat.TRANSLUCENT
      )
      params.gravity = Gravity.TOP or Gravity.START
      params.x = dp(16)
      params.y = dp(220)
      bubbleParams = params

      bubbleButton = button
      statusLabel = label
      bubbleContainer = container
      paint(COLOR_IDLE)

      // Drag to move, tap to talk.
      var startX = 0
      var startY = 0
      var touchX = 0f
      var touchY = 0f
      var moved = false
      button.setOnTouchListener { _, event ->
        when (event.action) {
          MotionEvent.ACTION_DOWN -> {
            startX = params.x
            startY = params.y
            touchX = event.rawX
            touchY = event.rawY
            moved = false
            true
          }
          MotionEvent.ACTION_MOVE -> {
            val dx = (event.rawX - touchX).toInt()
            val dy = (event.rawY - touchY).toInt()
            if (abs(dx) > dp(6) || abs(dy) > dp(6)) moved = true
            if (moved) {
              params.x = startX + dx
              params.y = startY + dy
              wm.updateViewLayout(container, params)
            }
            true
          }
          MotionEvent.ACTION_UP -> {
            if (!moved) onBubbleTapped()
            true
          }
          else -> false
        }
      }

      wm.addView(container, params)
      startWakeWordListening()
    }
  }

  fun hideBubble() {
    mainHandler.post {
      wakeWordMode = false
      stopRecognizer()
      mainHandler.removeCallbacks(resetBubble)
      try {
        stopService(Intent(this, MicForegroundService::class.java))
      } catch (_: Exception) {}
      val wm = windowManager
      val container = bubbleContainer
      if (wm != null && container != null) {
        try {
          wm.removeView(container)
        } catch (error: Exception) {
          // already removed
        }
      }
      bubbleContainer = null
      bubbleButton = null
      statusLabel = null
      bubbleParams = null
    }
  }

  // Changes the bubble's color and text.
  // state: idle, listening, thinking, working, done or error
  fun setStatus(state: String, text: String) {
    mainHandler.post {
      if (bubbleContainer == null) return@post
      mainHandler.removeCallbacks(resetBubble)

      when (state) {
        "listening" -> paint(COLOR_LISTENING)
        "thinking", "working" -> paint(COLOR_WORKING)
        "done" -> paint(COLOR_DONE)
        "error" -> paint(COLOR_ERROR)
        else -> paint(COLOR_IDLE)
      }

      if (text.isBlank()) {
        statusLabel?.visibility = View.GONE
      } else {
        // Keep the text inside the screen: nudge the bubble left if it's too near the edge.
        val params = bubbleParams
        val screenWidth = resources.displayMetrics.widthPixels
        if (params != null && params.x > screenWidth - dp(200)) {
          params.x = screenWidth - dp(200)
          bubbleContainer?.let { windowManager?.updateViewLayout(it, params) }
        }
        statusLabel?.maxWidth = (screenWidth - (params?.x ?: 0) - dp(80)).coerceAtMost(dp(240))
        statusLabel?.text = text.take(100)
        statusLabel?.visibility = View.VISIBLE
      }

      // Finished or failed: go back to normal after a few seconds.
      if (state == "done" || state == "error" || state == "idle") {
        mainHandler.postDelayed(resetBubble, 4000)
      }
    }
  }

  private fun paint(color: String) {
    val circle = GradientDrawable()
    circle.shape = GradientDrawable.OVAL
    circle.setColor(Color.parseColor(color))
    bubbleButton?.background = circle
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

  private fun onBubbleTapped() {
    val now = SystemClock.elapsedRealtime()
    if (now - lastMicTapAt <= 600) {
      lastMicTapAt = 0
      hideBubble()
      return
    }
    lastMicTapAt = now
    if (isListening) recognizer?.stopListening() else startListening(false)
  }

  // =====================================================
  // Part 3: listening to your voice
  // =====================================================

  private fun startListening(wakeMode: Boolean) {
    if (!SpeechRecognizer.isRecognitionAvailable(this)) {
      setStatus("error", "Speech recognition is not available on this phone")
      return
    }
    stopRecognizer()

    val speech = SpeechRecognizer.createSpeechRecognizer(this)
    recognizer = speech
    speech.setRecognitionListener(object : RecognitionListener {
      override fun onReadyForSpeech(params: Bundle?) {
        isListening = true
        setStatus("listening", if (wakeMode) "Say \"Assistant\"" else "Listening...")
      }

      override fun onPartialResults(partialResults: Bundle?) {
        val text = firstResult(partialResults)
        if (text.isNotBlank()) {
          if (wakeMode) {
            val activated = wakeWordRequest(text)
            if (activated != null) {
              stopRecognizer()
              if (activated.isBlank()) startListening(false)
              else {
                setStatus("thinking", activated)
                commandListener?.invoke(activated)
                scheduleWakeWordRestart()
              }
            }
          } else {
            setStatus("listening", text)
          }
        }
      }

      override fun onResults(results: Bundle?) {
        val text = firstResult(results)
        stopRecognizer()
        if (wakeMode) {
          val activated = wakeWordRequest(text)
          if (activated != null) {
            if (activated.isBlank()) startListening(false)
            else {
              setStatus("thinking", activated)
              commandListener?.invoke(activated)
              scheduleWakeWordRestart()
            }
          } else if (wakeWordMode) {
            mainHandler.postDelayed({ if (wakeWordMode) startListening(true) }, 700)
          }
        } else if (text.isBlank()) {
          setStatus("error", "Didn't catch that")
        } else {
          setStatus("thinking", text)
          commandListener?.invoke(text)
          scheduleWakeWordRestart()
        }
      }

      override fun onError(error: Int) {
        stopRecognizer()
        if (wakeMode && wakeWordMode) {
          mainHandler.postDelayed({ if (wakeWordMode) startListening(true) }, 900)
        } else {
          setStatus("error", errorText(error))
        }
      }

      override fun onBeginningOfSpeech() {}
      override fun onRmsChanged(rmsdB: Float) {}
      override fun onBufferReceived(buffer: ByteArray?) {}
      override fun onEndOfSpeech() {}
      override fun onEvent(eventType: Int, params: Bundle?) {}
    })

    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, VOICE_LANGUAGE)
    intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    // Hints to finish sooner after you stop talking (some phones ignore them).
    intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 800L)
    intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 800L)
    speech.startListening(intent)
  }

  private fun stopRecognizer() {
    isListening = false
    recognizer?.destroy()
    recognizer = null
  }

  fun startWakeWordListening() {
    wakeWordMode = true
    if (isListening) recognizer?.stopListening()
    mainHandler.post { startListening(true) }
  }

  private fun scheduleWakeWordRestart() {
    if (!wakeWordMode) return
    mainHandler.postDelayed({
      if (wakeWordMode) startListening(true)
    }, 3000)
  }

  private fun wakeWordRequest(text: String): String? {
    val normalized = text.lowercase().replace(Regex("[^a-z0-9]+"), " ").trim()
    val words = normalized.split(Regex("\\s+"))
    val index = words.indexOfFirst {
      it in setOf("assistant", "assitant", "asistant", "assistand")
    }
    if (index < 0) return null
    val request = words.drop(index + 1).joinToString(" ").trim()
    return request
  }

  private fun firstResult(bundle: Bundle?): String {
    return bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
  }

  private fun errorText(code: Int): String {
    return when (code) {
      SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Didn't catch that"
      SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission needed. Open the assistant app once."
      SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Speech recognition needs internet"
      SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Mic is busy, try again"
      else -> "Mic error ($code)"
    }
  }

  // =====================================================
  // Part 4: Yes/No card over other apps
  // =====================================================

  fun askApproval(question: String, onAnswer: (Boolean) -> Unit) {
    mainHandler.post {
      val wm = windowManager ?: (getSystemService(WINDOW_SERVICE) as WindowManager)
      val card = LinearLayout(this)
      var answered = false

      fun finish(answer: Boolean) {
        if (answered) return
        answered = true
        try {
          wm.removeView(card)
        } catch (error: Exception) {
          // already removed
        }
        onAnswer(answer)
      }

      card.orientation = LinearLayout.VERTICAL
      card.setPadding(dp(20), dp(20), dp(20), dp(16))
      val cardBackground = GradientDrawable()
      cardBackground.cornerRadius = dp(20).toFloat()
      cardBackground.setColor(Color.parseColor("#F21F2937"))
      card.background = cardBackground

      val title = TextView(this)
      title.text = question.take(200)
      title.setTextColor(Color.WHITE)
      title.textSize = 16f
      card.addView(title)

      val row = LinearLayout(this)
      row.orientation = LinearLayout.HORIZONTAL
      row.gravity = Gravity.END
      val rowParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      )
      rowParams.topMargin = dp(16)
      row.layoutParams = rowParams
      row.addView(makeButton("No", "#4B5563") { finish(false) })
      row.addView(makeButton("Yes", "#2563EB") { finish(true) })
      card.addView(row)

      val params = WindowManager.LayoutParams(
        dp(300),
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
        PixelFormat.TRANSLUCENT
      )
      params.gravity = Gravity.CENTER
      wm.addView(card, params)

      // No answer after 30 seconds means "No".
      mainHandler.postDelayed({ finish(false) }, 30000)
    }
  }

  private fun makeButton(label: String, color: String, onClick: () -> Unit): TextView {
    val button = TextView(this)
    button.text = label
    button.setTextColor(Color.WHITE)
    button.textSize = 16f
    button.gravity = Gravity.CENTER
    button.setPadding(dp(24), dp(10), dp(24), dp(10))
    val background = GradientDrawable()
    background.cornerRadius = dp(12).toFloat()
    background.setColor(Color.parseColor(color))
    button.background = background
    val params = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.WRAP_CONTENT,
      LinearLayout.LayoutParams.WRAP_CONTENT
    )
    params.leftMargin = dp(8)
    button.layoutParams = params
    button.setOnClickListener { onClick() }
    return button
  }

  // =====================================================
  // Part 5: helpers for reading the screen
  // =====================================================

  // The window of the app the user is looking at. Retries briefly while an app is opening.
  // OPTIMIZATION: Reduced from 6 retries * 200ms = 1.2s to 3 retries * 100ms = 300ms
  private fun activeRoot(): AccessibilityNodeInfo? {
    repeat(3) {
      val root = findAppRoot()
      if (root != null) return root
      Thread.sleep(100)
    }
    return null
  }

  // Windows are listed front to back. We take the first normal app window,
  // which skips the keyboard, our bubble and other overlays.
  private fun findAppRoot(): AccessibilityNodeInfo? {
    for (window in windows) {
      if (window.type == AccessibilityWindowInfo.TYPE_APPLICATION) {
        val root = window.root
        if (root != null) return root
      }
    }
    // Fallback when the window list is empty. Never use the keyboard.
    val active = rootInActiveWindow
    val owner = active?.packageName?.toString().orEmpty()
    return if (owner.contains("inputmethod") || owner.contains("keyboard")) null else active
  }

  // The message shown when no screen could be read at all.
  private fun cannotRead(): String {
    return "failed: could not read the screen (windows seen: ${windows.size}). " +
      "Switch 'Voice Assistant Screen Control' off and on in Accessibility settings. " +
      "Some apps also block screen reading."
  }

  // If our own assistant app is on screen, there is nothing else to control.
  private fun ownAppMessage(root: AccessibilityNodeInfo): String? {
    return if (root.packageName?.toString() == packageName) {
      "failed: the assistant's own app is on screen. Switch to the other app first."
    } else null
  }

  // Normal text fields, plus custom ones (like ChatGPT's box) that can accept typed text.
  private fun isTextField(node: AccessibilityNodeInfo): Boolean {
    if (node.isEditable) return true
    if (node.className?.toString()?.contains("EditText") == true) return true
    return node.actionList.any { it.id == AccessibilityNodeInfo.ACTION_SET_TEXT }
  }

  // Walks the screen and collects fields, buttons and text.
  // onlyVisible = false also looks at parts that Android says are off screen.
  // Optimized for speed: reduced depth, item limits, skips invisible by default.
  private fun collectItems(root: AccessibilityNodeInfo, onlyVisible: Boolean = true): List<ScreenItem> {
    val items = mutableListOf<ScreenItem>()
    var lastText = "" // latest plain text, used to name a field that has no hint

    fun walk(node: AccessibilityNodeInfo?, depth: Int) {
      // OPTIMIZATION: Reduced max depth from 40 to 20, max items from 150 to 80
      if (node == null || depth > 20 || items.size >= 80) return
      if (onlyVisible && !node.isVisibleToUser) return // skip everything off screen (faster)

      val text = node.text?.toString()?.trim().orEmpty()
      val description = node.contentDescription?.toString()?.trim().orEmpty()

      if (isTextField(node)) {
        // A text field. Its name is the hint, or the text just above it.
        val showingHint = Build.VERSION.SDK_INT >= 26 && node.isShowingHintText
        val hint = if (Build.VERSION.SDK_INT >= 26) node.hintText?.toString().orEmpty() else ""
        val current = if (showingHint) "" else text
        val label = listOf(hint, description, if (showingHint) text else "", lastText, idName(node))
          .firstOrNull { it.isNotBlank() } ?: "unnamed field"
        val kind = if (node.isPassword) "password" else "field"
        items.add(ScreenItem(kind, label.take(60), current, node))
        lastText = ""
      } else if (node.isClickable) {
        // A button. Its name is its text, or the text inside it.
        val label = listOf(text, description, descendantText(node, 0))
          .firstOrNull { it.isNotBlank() }
        if (label != null) items.add(ScreenItem("button", label.take(60), "", node))
      } else if (text.isNotEmpty() && text.length <= 200) {
        // OPTIMIZATION: Skip very long text nodes (likely not actionable)
        items.add(ScreenItem("text", text.take(80), "", node))
        lastText = text
      }

      // OPTIMIZATION: Only recurse into children if node has children and we haven't hit limits
      if (node.childCount > 0 && items.size < 80 && depth < 20) {
        for (i in 0 until node.childCount) {
          walk(node.getChild(i), depth + 1)
        }
      }
    }

    walk(root, 0)
    return items
  }

  // Text found inside a node (used to name buttons made of several views).
  private fun descendantText(node: AccessibilityNodeInfo, depth: Int): String {
    if (depth > 4) return ""
    val parts = mutableListOf<String>()
    for (i in 0 until node.childCount) {
      val child = node.getChild(i) ?: continue
      val own = child.text?.toString()?.trim().orEmpty()
        .ifEmpty { child.contentDescription?.toString()?.trim().orEmpty() }
      if (own.isNotEmpty()) {
        parts.add(own)
      } else {
        val deeper = descendantText(child, depth + 1)
        if (deeper.isNotEmpty()) parts.add(deeper)
      }
    }
    return parts.joinToString(" ")
  }

  // "com.app:id/first_name" -> "first name"
  private fun idName(node: AccessibilityNodeInfo): String {
    return node.viewIdResourceName?.substringAfterLast("/")?.replace("_", " ").orEmpty()
  }

  // Lowercase and keep only letters and digits, so "E-mail" matches "email".
  private fun simplify(text: String): String = text.lowercase().filter { it.isLetterOrDigit() }

  // Finds items by name: exact, then "starts with", then "contains", then any shared word.
  private fun findMatches(items: List<ScreenItem>, query: String): List<ScreenItem> {
    val wanted = simplify(query)
    if (wanted.isEmpty()) return emptyList()

    val exact = items.filter { simplify(it.label) == wanted }
    if (exact.isNotEmpty()) return exact

    val startsWith = items.filter { simplify(it.label).startsWith(wanted) }
    if (startsWith.isNotEmpty()) return startsWith

    val contains = items.filter { simplify(it.label).contains(wanted) }
    if (contains.isNotEmpty()) return contains

    // "search field" should find "Search Google or type URL"
    val words = query.lowercase().split(Regex("[^a-z0-9]+"))
      .filter { it.length >= 3 && it !in IGNORED_WORDS }
    if (words.isEmpty()) return emptyList()
    return items.filter { item -> words.any { word -> simplify(item.label).contains(word) } }
  }

  private fun names(items: List<ScreenItem>): String {
    return items.take(8).joinToString(", ") { it.label }
  }

  private fun isSensitive(label: String): Boolean {
    val words = label.lowercase().split(Regex("[^a-z]+")).filter { it.isNotEmpty() }
    val padded = " " + words.joinToString(" ") + " "
    return SENSITIVE_WORDS.any { padded.contains(" $it ") }
  }
}