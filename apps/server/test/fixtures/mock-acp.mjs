import readline from "node:readline";

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

const sessions = new Map();
let sessionCounter = 1;
let permissionRequestId = 1000;

const send = (payload) => {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
};

const buildSessionState = (sessionId, cwd, overrides = {}) => {
  const currentModeId = overrides.currentModeId ?? "default";
  const currentModelId = overrides.currentModelId ?? "mock-coder";
  return {
    sessionId,
    cwd,
    currentModeId,
    currentModelId,
    availableModes: [
      { id: "default", name: "Default", description: "Standard mode" },
      { id: "plan", name: "Plan", description: "Planning mode" },
    ],
    availableModels: [
      { modelId: "mock-coder", name: "Mock Coder", description: "Fixture model" },
      { modelId: "mock-fast", name: "Mock Fast", description: "Fast fixture model" },
    ],
    configOptions: [
      {
        id: "mode",
        name: "Mode",
        description: "Session mode",
        category: "mode",
        type: "select",
        currentValue: currentModeId,
        options: [
          { value: "default", name: "Default", description: "Standard mode" },
          { value: "plan", name: "Plan", description: "Planning mode" },
        ],
      },
      {
        id: "model",
        name: "Model",
        description: "Session model",
        category: "model",
        type: "select",
        currentValue: currentModelId,
        options: [
          { value: "mock-coder", name: "Mock Coder", description: "Fixture model" },
          { value: "mock-fast", name: "Mock Fast", description: "Fast fixture model" },
        ],
      },
    ],
  };
};

const updateSession = (sessionId, patch) => {
  const current = sessions.get(sessionId);
  const next = {
    ...current,
    ...patch,
  };
  next.configOptions = next.configOptions.map((option) => {
    if (option.id === "mode") {
      return { ...option, currentValue: next.currentModeId };
    }
    if (option.id === "model") {
      return { ...option, currentValue: next.currentModelId };
    }
    return option;
  });
  sessions.set(sessionId, next);
  return next;
};

const emitPromptLifecycle = (session, kind, text) => {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: session.sessionId,
      update: {
        sessionUpdate: "session_info_update",
        title: `Mock ${kind}`,
        cwd: session.cwd,
        currentModeId: session.currentModeId,
        currentModelId: session.currentModelId,
      },
    },
  });

  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: session.sessionId,
      update: {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: `Thinking about ${kind}` },
      },
    },
  });

  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: session.sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: `${kind}-tool`,
        title: `${kind} tool`,
        status: "in_progress",
        rawInput: { command: "echo mock" },
      },
    },
  });

  send({
    jsonrpc: "2.0",
    id: permissionRequestId++,
    method: "session/request_permission",
    params: {
      sessionId: session.sessionId,
      toolCallId: `${kind}-tool`,
      title: `${kind} permission`,
    },
  });

  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: session.sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: `${kind}-tool`,
        status: "completed",
        rawOutput: { ok: true },
        content: [{ type: "content", content: { type: "text", text: `${kind} tool completed` } }],
      },
    },
  });

  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: session.sessionId,
      update: {
        sessionUpdate: "plan",
        entries: [
          { content: "Inspect repository", priority: "medium", status: "completed" },
          { content: "Summarize output", priority: "medium", status: "in_progress" },
        ],
      },
    },
  });

  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: session.sessionId,
      update: {
        sessionUpdate: "usage_update",
        used: 42,
        size: 1000,
        cost: { amount: 0.01, currency: "USD" },
      },
    },
  });

  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: session.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    },
  });
};

rl.on("line", (line) => {
  if (!line.trim()) {
    return;
  }

  const message = JSON.parse(line);

  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          promptCapabilities: {
            image: false,
            audio: false,
            embeddedContext: false,
          },
          loadSession: true,
        },
      },
    });
    return;
  }

  if (message.method === "session/new") {
    const sessionId = `mock-session-${sessionCounter++}`;
    const session = buildSessionState(sessionId, message.params?.cwd ?? process.cwd());
    sessions.set(sessionId, session);
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: session,
    });
    return;
  }

  if (message.method === "session/load") {
    const existing = sessions.get(message.params?.sessionId);
    if (!existing) {
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: -32004,
          message: "Session not found",
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: existing,
    });
    return;
  }

  if (message.method === "session/set_mode") {
    const session = updateSession(message.params?.sessionId, {
      currentModeId: message.params?.modeId,
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: session.sessionId,
        update: {
          sessionUpdate: "current_mode_update",
          currentModeId: session.currentModeId,
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {},
    });
    return;
  }

  if (message.method === "session/set_model") {
    const session = updateSession(message.params?.sessionId, {
      currentModelId: message.params?.modelId,
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: session.sessionId,
        update: {
          sessionUpdate: "session_info_update",
          title: "Mock session",
          cwd: session.cwd,
          currentModeId: session.currentModeId,
          currentModelId: session.currentModelId,
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {},
    });
    return;
  }

  if (message.method === "session/set_config_option") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {},
    });
    return;
  }

  if (message.method === "session/prompt") {
    const promptText = message.params?.prompt?.[0]?.text ?? "";
    const session = sessions.get(message.params?.sessionId);
    if (!session) {
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: -32004,
          message: "Session not found",
        },
      });
      return;
    }

    if (String(promptText).includes("PLAN")) {
      emitPromptLifecycle(session, "plan", "Mock plan output");
    } else if (String(promptText).includes("EXECUTE")) {
      emitPromptLifecycle(session, "execute", "Mock execution output");
    } else {
      emitPromptLifecycle(session, "chat", `Mock chat response: ${promptText}`);
    }

    const finish = () =>
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          stopReason: "end_turn",
        },
      });

    if (String(promptText).toLowerCase().includes("slow")) {
      setTimeout(finish, 250);
    } else {
      finish();
    }
    return;
  }

  if (message.method === "session/cancel") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        stopReason: "cancelled",
      },
    });
    return;
  }

  if (typeof message.id === "number" && message.jsonrpc === "2.0") {
    return;
  }
});
