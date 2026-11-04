@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package app.aglit.mobile

import dev.ggoggam.vitre.agent.PageAccessPolicy
import dev.ggoggam.vitre.agent.PageActionAuthorizer
import dev.ggoggam.vitre.agent.PageActionDecision
import dev.ggoggam.vitre.agent.PageActionKind
import dev.ggoggam.vitre.agent.session.WebViewSessions
import dev.ggoggam.vitre.core.webview.IosWebViewController
import dev.ggoggam.vitre.core.workflow.LocatorJs
import dev.ggoggam.vitre.core.workflow.WorkflowStep
import dev.ggoggam.vitre.core.workflow.Template
import dev.ggoggam.vitre.mcp.McpServer
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import platform.Foundation.NSURL
import platform.WebKit.WKWebView
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

/** App-owned facade. JSON-RPC stays in process; a website never receives this object. */
class AglitVitreHost(webView: WKWebView, private val onApproval: (String) -> Unit) {
    private class OriginatingCall(val id: Long, val clientId: String, val authorized: () -> Boolean) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<OriginatingCall>
    }
    private data class Approval(val answer: CompletableDeferred<Boolean>, val call: Long)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val controller = IosWebViewController(webView, navigationTimeoutMs = 25_000, scriptTimeoutMs = 10_000)
    private val approvals = mutableMapOf<Long, Approval>()
    private val calls = mutableMapOf<Long, Job>()
    private var sequence = 0L
    private val sessions = WebViewSessions().apply { register("browser", controller, "This phone’s browser") }
    private val server = McpServer(sessions, scope, accessPolicy = PageAccessPolicy(
        enabledActions = setOf(PageActionKind.Snapshot, PageActionKind.Navigate, PageActionKind.Click, PageActionKind.Input, PageActionKind.WaitFor, PageActionKind.Evaluate),
        authorizer = PageActionAuthorizer { request -> withContext(Dispatchers.Main.immediate) authorize@ {
            val origin = currentCoroutineContext()[OriginatingCall]
                ?: return@authorize PageActionDecision.Deny("Browser call is no longer active")
            if (!origin.authorized()) return@authorize PageActionDecision.Deny("Computer work lease ended or app is inactive")
            val url = request.requestedUrl
            if (url != null) {
                val parsed = NSURL.URLWithString(url)
                if (parsed?.scheme?.lowercase() != "https" || parsed.host == null || parsed.user != null || parsed.password != null || url.length > 2048) {
                    return@authorize PageActionDecision.Deny("Only HTTPS website navigation is available")
                }
            }
            if (request.kind == PageActionKind.Input && request.locator != null) {
                val element = LocatorJs.first(request.locator!!)
                val sensitive = controller.evaluateJs("""(function(){var e=$element;return !!e && e.matches('input[type="password"],input[type="file"],[autocomplete="one-time-code"],[autocomplete^="cc-"]');})()""")
                if (sensitive == "true") return@authorize PageActionDecision.Deny("This field requires manual input")
            }
            if (request.kind == PageActionKind.Click || request.kind == PageActionKind.Input || request.kind == PageActionKind.Evaluate) {
                val call = origin
                val id = ++sequence
                val answer = CompletableDeferred<Boolean>()
                approvals[id] = Approval(answer, call.id)
                try {
                    onApproval(buildJsonObject {
                        put("id", id); put("callId", call.clientId); put("action", request.kind.toolName)
                        put("detail", if (request.kind == PageActionKind.Input) "Enter text into this page." else if (request.kind == PageActionKind.Evaluate) "Run privileged JavaScript in this page." else "Click an element on this page.")
                        val evaluation = request.step as? WorkflowStep.EvaluateJs
                        if (evaluation != null) put("script", evaluation.script)
                        val input = request.step as? WorkflowStep.Input
                        val literal = input?.text as? Template.Literal
                        if (literal != null) put("text", literal.value.take(240))
                    }.toString())
                    if (!withTimeout(60_000) { answer.await() }) return@authorize PageActionDecision.Deny("Browser action cancelled")
                } finally { approvals.remove(id) }
            }
            if (!origin.authorized()) return@authorize PageActionDecision.Deny("Computer work lease ended or app is inactive")
            PageActionDecision.Allow
        } },
    ))

    fun exchange(message: String, clientCallId: String = "", authorized: () -> Boolean = { true }, completion: (String?, String?) -> Unit): Long {
        val id = ++sequence
        if (message.length > 512_000 || calls.size >= 16) { completion(null, "Vitre request limit reached"); return id }
        val job = scope.launch(OriginatingCall(id, clientCallId, authorized), start = CoroutineStart.LAZY) {
            try { completion(withTimeout(90_000) { server.handle(message) }, null) }
            catch (failure: CancellationException) { completion(null, "Browser action cancelled") }
            catch (failure: Exception) { completion(null, failure.message ?: "Vitre request failed") }
            finally { calls.remove(id) }
        }
        calls[id] = job
        job.start()
        return id
    }
    fun approvalCall(id: Long): Long? = approvals[id]?.call
    fun answerApproval(id: Long, allow: Boolean) { approvals[id]?.answer?.complete(allow) }
    fun cancel(id: Long) { calls[id]?.cancel() }
    fun close() { scope.cancel(); controller.close(); approvals.clear(); calls.clear() }
}
