# Conversational progress

Text chats show a transient filler card after 1.2 seconds without current-turn output. Earlier assistant replies, thoughts, and tool executions do not suppress later-turn progress. Current-turn output and pending approvals take precedence; the existing Gemini and voice-server-loop exclusions remain.

Browser voice speaks at most one filler per waiting user turn, once playback is ready. A filler that disappears before readiness is discarded. Ordinary tool progress stays silent. Desktop voice distinguishes automatic filler speech from ordinary progress and permits a new acknowledgement before each invocation.

The shared voice-transcription filter ignores empty input, known bracketed sound annotations (including missing closing brackets), and hesitation-only utterances before browser or desktop voice turn dispatch. It preserves short commands, substantive speech with hesitation, and sung syllables. Transcription-only capture retains its raw transcript contract; native mobile retains ownership of dispatch and playback.

These changes improve visible responsiveness and avoid needless non-speech turns. They do not establish the source of all model/tool latency. Measure live first-response timing and check the native mobile owner separately; focused tests do not prove a deployed voice session.
