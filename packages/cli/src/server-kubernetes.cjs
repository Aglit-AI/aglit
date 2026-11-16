"use strict";

const { randomUUID } = require("node:crypto");

function kubernetesWorkload(props, inputs) {
  const { namespace } = props;
  const labels = { app: "aglit" };
  const runtimeArgs = [
    "--config", "/config/server.json",
    "--state-dir", "/disk/aglit",
    "--secrets-file", "/runtime/auth.env",
  ];
  const securityContext = {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
  };
  const config = { name: "config", mountPath: "/config", readOnly: true };
  const disk = { name: "disk", mountPath: "/disk" };
  const runtime = { name: "runtime", mountPath: "/runtime" };

  const state = {
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: { name: "aglit-state", namespace },
    spec: {
      storageClassName: props.storageClassName,
      accessModes: [props.accessMode ?? "ReadWriteOncePod"],
      resources: { requests: { storage: props.storage ?? "10Gi" } },
    },
  };
  const workload = [
    {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "aglit-proxy", namespace },
      data: {
        Caddyfile: [
          "{", "  admin off", "  auto_https off", "}",
          ":8080 {",
          "  reverse_proxy 127.0.0.1:59090 {",
          "    header_up X-Forwarded-Proto " + (props.localTesting ? "http" : "https"),
          "  }", "}",
        ].join("\n"),
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: "aglit", namespace },
      spec: {
        type: "ClusterIP",
        selector: labels,
        ports: [{ name: "http", port: 80, targetPort: "proxy" }],
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: "aglit", namespace },
      spec: {
        replicas: 1,
        strategy: { type: "Recreate" },
        selector: { matchLabels: labels },
        template: {
          metadata: { labels, ...(inputs && { annotations: { "aglit.ai/rollout": randomUUID() } }) },
          spec: {
            automountServiceAccountToken: false,
            terminationGracePeriodSeconds: 60,
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 10001,
              runAsGroup: 10001,
              fsGroup: 10001,
              seccompProfile: { type: "RuntimeDefault" },
            },
            initContainers: [{
              name: "prepare-config",
              image: props.image,
              ...(props.localTesting ? { imagePullPolicy: "Never" } : {}),
              securityContext,
              // Aglit requires an owned, non-symlink, mode-0600 secret file.
              command: ["sh", "-ec", 'umask 077; cat /input/auth.env > /runtime/auth.env; exec "$@"', "sh"],
              args: ["aglit-server", "check", ...runtimeArgs],
              volumeMounts: [config, disk, runtime, {
                name: "secret", mountPath: "/input", readOnly: true,
              }],
            }],
            containers: [
              {
                name: "aglit",
                image: props.image,
                ...(props.localTesting ? { imagePullPolicy: "Never" } : {}),
                securityContext,
                command: ["aglit-server"],
                args: ["start", ...runtimeArgs],
                volumeMounts: [config, disk, { ...runtime, readOnly: true }],
              },
              {
                name: "proxy",
                image: props.proxyImage,
                ...(props.localTesting ? { imagePullPolicy: "Never" } : {}),
                securityContext,
                command: ["caddy", "run", "--config", "/proxy/Caddyfile", "--adapter", "caddyfile"],
                env: [
                  { name: "XDG_CONFIG_HOME", value: "/tmp" },
                  { name: "XDG_DATA_HOME", value: "/tmp" },
                ],
                ports: [{ name: "proxy", containerPort: 8080 }],
                readinessProbe: { httpGet: { path: "/health", port: "proxy" } },
                volumeMounts: [{ name: "proxy", mountPath: "/proxy", readOnly: true }],
              },
            ],
            volumes: [
              { name: "config", configMap: { name: props.configMap } },
              { name: "secret", secret: { secretName: props.authSecret, defaultMode: 0o440 } },
              { name: "disk", persistentVolumeClaim: { claimName: "aglit-state" } },
              { name: "runtime", emptyDir: { medium: "Memory" } },
              { name: "proxy", configMap: { name: "aglit-proxy" } },
            ],
          },
        },
      },
    },
  ];
  if (inputs) {
    workload.unshift({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: props.configMap, namespace },
      data: { "server.json": JSON.stringify(inputs.settings) },
    }, {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: props.authSecret, namespace },
      data: { "auth.env": Buffer.from(inputs.authEnv).toString("base64") },
    });
  }
  return { apiVersion: "v1", kind: "List", items: [state, ...workload] };
}

module.exports = { kubernetesWorkload };
