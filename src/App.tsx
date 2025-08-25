import React, { useState } from "react";
import {
  Background,
  Sidebar,
  ChatArea,
  IntegrationsSection,
  BrandIcon,
  Message,
  Provider
} from "./components";

declare global {
  interface Window { api: {
    chat: (_args: { provider: "openai"|"anthropic", messages: {role:"user"|"assistant"|"system", content:string}[], model?: string }) => Promise<{ text: string }>
  } }
}

// Enterprise Desktop mock styled with a16z pattern background + e2e chat wiring
export default function EnterpriseDesktopHome() {
  const [agent, setAgent] = useState("Executive Assistant");
  const [messages, setMessages] = useState<Message[]>([]);
  const [provider, setProvider] = useState<Provider>("openai");

  async function sendMessage(content: string) {
    const newMsgs: Message[] = [...messages, { role: "user", content }];
    setMessages(newMsgs);
    try {
      const res = await window.api.chat({
        provider,
        messages: newMsgs.map(m => ({ role: m.role, content: m.content })),
      });
      setMessages([...newMsgs, { role: "assistant", content: res.text }]);
    } catch (err:any) {
      setMessages([...newMsgs, { role: "assistant", content: "⚠️ " + (err?.message || "Request failed") }]);
    }
  }

  return (
    <div
      className="relative flex h-screen text-zinc-100"
      style={{ 
        fontFamily: "Inter Tight, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
      }}
    >
      {/* Background */}
      <Background />

      {/* Sidebar */}
      <Sidebar />

      {/* Main */}
      <main className="flex-1 overflow-auto flex flex-col justify-center" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
        <div className="mx-auto max-w-[880px] px-8 pt-8 pb-8" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <div className="flex items-center gap-3">
            <BrandIcon />
            <h1 className="text-[38px] md:text-[46px] font-semibold tracking-tight text-white">Good afternoon, Allen! 👋</h1>
          </div>

          {/* Chat Area */}
          <ChatArea
            messages={messages}
            onSendMessage={sendMessage}
            provider={provider}
            onProviderChange={setProvider}
            agent={agent}
            onAgentChange={setAgent}
          />

          {/* Integrations Section */}
          <IntegrationsSection />

          <div className="mt-10 text-xs text-zinc-500">
            Tip: Press <span className="inline-flex items-center gap-1 border border-[#2b2b2e] rounded px-1.5 py-0.5">⌘K</span> for commands.
          </div>
        </div>
      </main>
    </div>
  );
}
