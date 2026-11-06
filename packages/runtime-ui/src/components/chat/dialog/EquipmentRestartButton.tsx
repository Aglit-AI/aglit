import { useEffect, useRef, useState } from "react";
import { RotateCw } from "lucide-react";
import type { RemoteHeaderDeviceOption } from "../../aglit/RemoteDeviceSelector";
import { useRemoteBootstrapStore } from "../../../stores/remoteBootstrapStore";
import { executeTool } from "../../../hooks/useToolsAPI";

export function recoverySourceEmployeeId(
  device: RemoteHeaderDeviceOption,
): string | undefined {
  if (device.vmRecovery?.employeeId) return device.vmRecovery.employeeId;
  const agents = [
    ...new Set(
      (device.managedWorkspaces ?? [])
        .map((workspace) => workspace.primaryAssistantEmployeeId)
        .filter(Boolean),
    ),
  ];
  return agents.length === 1 ? agents[0] : undefined;
}

export function selectRecoverySource(
  target: RemoteHeaderDeviceOption,
  devices: readonly RemoteHeaderDeviceOption[],
): RemoteHeaderDeviceOption | undefined {
  if (!target.vmRecovery || !target.employeeTeam) return undefined;
  // Prefer another serving teammate; never require the offline target's tunnel.
  return [...devices]
    .sort(
      (a, b) =>
        Number(a.deviceId === target.deviceId) -
        Number(b.deviceId === target.deviceId),
    )
    .find(
      (device) =>
        device.employeeTeam?.id === target.employeeTeam!.id &&
        recoverySourceEmployeeId(device) &&
        device.enabled !== false &&
        device.isHealthy !== false,
    );
}

export function EquipmentRestartButton({
  device,
}: {
  device: RemoteHeaderDeviceOption;
}) {
  const devices = useRemoteBootstrapStore((state) => state.remoteHeaderDevices);
  const source = selectRecoverySource(device, devices);
  const sourceEmployeeId = source && recoverySourceEmployeeId(source);
  const requestId = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [queued, setQueued] = useState(false);
  useEffect(() => {
    requestId.current = null;
    setPending(false);
    setQueued(false);
    setMessage("");
  }, [device.deviceId]);
  if (!device.vmRecovery) return null;
  const restart = async () => {
    if (!source || !sourceEmployeeId || pending || queued) return;
    requestId.current ??= crypto.randomUUID();
    setPending(true);
    setMessage("");
    try {
      const result = await executeTool({
        employeeId: sourceEmployeeId,
        deviceId: source.deviceId,
        toolName: "p1_employee",
        args: {
          action: "restart_vm",
          employee_id: device.vmRecovery!.employeeId,
          request_id: requestId.current,
        },
        userHidden: false,
        userInitiated: true,
        source: "user",
        x_aglit_ai_tool_reason: "Restart employee VM",
        x_aglit_ai_risk_score: 65,
      });
      if (result.deferred) {
        setQueued(true);
        setMessage("Restart request is awaiting approval or processing.");
      } else if (!result.success || result.isError) {
        setMessage(
          result.error || "Unable to confirm the restart request. Try again.",
        );
      } else {
        const status = result.data?.status;
        if (status === "queued") {
          setQueued(true);
          setMessage("Restart queued. The host checks every minute.");
        } else if (status === "restart_started") {
          setQueued(true);
          setMessage("VM restart started.");
        } else {
          requestId.current = null;
          setMessage(
            status === "expired"
              ? "Restart request expired."
              : "VM restart failed.",
          );
        }
      }
    } catch {
      setMessage("Unable to confirm the restart request. Try again.");
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="mb-3 space-y-1.5">
      <button
        type="button"
        onClick={restart}
        disabled={!source || pending || queued}
        className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-800 disabled:opacity-50"
      >
        <RotateCw className="h-3.5 w-3.5" />
        {pending
          ? "Requesting restart…"
          : queued
            ? "Restart requested"
            : "Restart VM"}
      </button>
      <p className="text-[11px] text-neutral-500">
        Restarting interrupts work on this VM.
      </p>
      {!source && (
        <p className="text-[11px] text-neutral-500">
          A connected employee in the same team is required to request a
          restart.
        </p>
      )}
      {message && (
        <p role="status" className="text-[11px] text-neutral-600">
          {message}
        </p>
      )}
    </div>
  );
}
