import { describe, expect, it, jest } from "@jest/globals";

import {
  deliverMobileEmployeeRouteTarget,
  isMobileEmployeeRouteTargetChange,
  parseMobileEmployeeRouteTarget,
  resolveMobileEmployeeRouteAgentId,
} from "./mobileRemoteRouteChange";

describe("parseMobileEmployeeRouteTarget", () => {
  it("accepts a complete route message and preserves its exact ids", () => {
    expect(
      parseMobileEmployeeRouteTarget({
        type: "mobileRemoteRouteChanged",
        route: {
          deviceId: " device-new ",
          workspaceId: " workspace-new ",
          view: "new-chat",
          sessionId: null,
          mode: "text",
          agentId: " agent-new ",
          sessionInitAgentId: " agent-new ",
        },
      }),
    ).toEqual({
      deviceId: "device-new",
      workspaceId: "workspace-new",
      view: "new-chat",
      sessionId: null,
      mode: "text",
      agentId: "agent-new",
      sessionInitAgentId: "agent-new",
    });
  });

  it.each([
    { type: "mobileRemoteRouteChanged", route: { deviceId: "device-new" } },
    {
      type: "mobileRemoteRouteChanged",
      route: {
        deviceId: "device-new",
        workspaceId: "",
        view: "new-chat",
        sessionId: null,
        mode: "text",
        agentId: null,
        sessionInitAgentId: null,
      },
    },
    {
      type: "mobileRemoteRouteChanged",
      route: {
        deviceId: "device-new",
        workspaceId: "workspace-new",
        view: "guessed-view",
        sessionId: null,
        mode: "text",
        agentId: null,
        sessionInitAgentId: null,
      },
    },
    {
      type: "someOtherMessage",
      route: {
        deviceId: "device-new",
        workspaceId: "workspace-new",
        view: "new-chat",
        sessionId: null,
        mode: "text",
        agentId: null,
        sessionInitAgentId: null,
      },
    },
  ])("rejects incomplete or noncanonical messages", (message) => {
    expect(parseMobileEmployeeRouteTarget(message)).toBeNull();
  });

  it("delivers one validated route to the native callback", () => {
    const onRouteChanged = jest.fn();
    const delivered = deliverMobileEmployeeRouteTarget(
      {
        type: "mobileRemoteRouteChanged",
        route: {
          deviceId: "device-new",
          workspaceId: "workspace-new",
          view: "new-chat",
          sessionId: null,
          mode: "text",
          agentId: null,
          sessionInitAgentId: null,
        },
      },
      onRouteChanged,
    );

    expect(delivered).toBe(true);
    expect(onRouteChanged).toHaveBeenCalledTimes(1);
    expect(onRouteChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: "device-new",
        workspaceId: "workspace-new",
      }),
    );
  });

  it("only adopts events that identify a different employee scope", () => {
    const route = parseMobileEmployeeRouteTarget({
      type: "mobileRemoteRouteChanged",
      route: {
        deviceId: "device-new",
        workspaceId: "workspace-new",
        view: "new-chat",
        sessionId: null,
        mode: "text",
        agentId: null,
        sessionInitAgentId: null,
      },
    });
    expect(route).not.toBeNull();
    expect(
      isMobileEmployeeRouteTargetChange(route!, {
        deviceId: "device-old",
        workspaceId: "workspace-old",
      }),
    ).toBe(true);
    expect(
      isMobileEmployeeRouteTargetChange(route!, {
        deviceId: "device-new",
        workspaceId: "workspace-new",
      }),
    ).toBe(false);
  });
});

describe("mobile route agent ownership", () => {
  const route = {
    deviceId: "mike-device",
    workspaceId: "team",
    view: "new-chat" as const,
    sessionId: null,
    mode: "text" as const,
    agentId: "mike",
    sessionInitAgentId: "eglit",
  };
  const previous = {
    deviceId: "eglit-device",
    workspaceId: "team",
    agentId: "eglit",
  };
  it("uses the routed owner over an old initialization hint", () => {
    expect(resolveMobileEmployeeRouteAgentId(route, previous)).toBe("mike");
  });
  it("does not carry an employee into another device or workspace", () => {
    const unbound = { ...route, agentId: null, sessionInitAgentId: null };
    expect(resolveMobileEmployeeRouteAgentId(unbound, previous)).toBe("");
    expect(
      resolveMobileEmployeeRouteAgentId(unbound, {
        ...previous,
        deviceId: route.deviceId,
        workspaceId: "other",
      }),
    ).toBe("");
  });
  it("retains the existing agent only within the same employee scope", () => {
    expect(
      resolveMobileEmployeeRouteAgentId(
        { ...route, agentId: null, sessionInitAgentId: null },
        { ...previous, deviceId: route.deviceId, agentId: "mike" },
      ),
    ).toBe("mike");
  });
});
