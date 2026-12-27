import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const mobileRoot = path.resolve(import.meta.dirname, "..");

function loadTsModule(relPath) {
  const fullPath = path.join(mobileRoot, relPath);
  const src = fs.readFileSync(fullPath, "utf8");
  const out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", out);
  fn(require, mod, mod.exports);
  return mod.exports;
}

const notifications = loadTsModule(
  "src/features/notifications/notificationCore.ts"
);

function makeDeps(overrides = {}) {
  const calls = [];
  const deps = {
    platformOS: "android",
    isDevice: true,
    getProjectId: () => "test-project-id",
    setAndroidChannel: async (channelId) => {
      calls.push(`channel:${channelId}`);
    },
    getPermissions: async () => {
      calls.push("getPermissions");
      return { status: "undetermined", canAskAgain: true };
    },
    requestPermissions: async () => {
      calls.push("requestPermissions");
      return { status: "granted", canAskAgain: true };
    },
    getExpoPushToken: async (projectId) => {
      calls.push(`token:${projectId}`);
      return "ExponentPushToken[mock-token]";
    },
    ...overrides,
  };
  return { deps, calls };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test("resolveEasProjectId reads easConfig then expoConfig without hardcoding", () => {
  assert.equal(
    notifications.resolveEasProjectId(
      { extra: { eas: { projectId: "expo-id" } } },
      { projectId: "eas-id" }
    ),
    "eas-id"
  );
  assert.equal(
    notifications.resolveEasProjectId(
      { extra: { eas: { projectId: "  expo-id  " } } },
      undefined
    ),
    "expo-id"
  );
  assert.equal(
    notifications.resolveEasProjectId({ extra: { eas: { projectId: "   " } } }, null),
    null
  );
  assert.equal(notifications.resolveEasProjectId(undefined, undefined), null);
});

await test("Android registration creates match-updates channel before prompting and resolves token", async () => {
  const { deps, calls } = makeDeps();
  const result = await notifications.registerForMatchNotifications(deps);
  assert.equal(result.status, "registered");
  assert.equal(result.permission, "granted");
  assert.equal(result.didRequestPermission, true);
  assert.equal(result.token, "ExponentPushToken[mock-token]");
  assert.deepEqual(calls, [
    "channel:match-updates",
    "getPermissions",
    "requestPermissions",
    "token:test-project-id",
  ]);
});

await test("already granted permission skips prompt and retrieves token", async () => {
  const { deps, calls } = makeDeps({
    getPermissions: async () => {
      calls.push("getPermissions");
      return { status: "granted", canAskAgain: true };
    },
  });
  const result = await notifications.registerForMatchNotifications(deps);
  assert.equal(result.status, "registered");
  assert.equal(result.didRequestPermission, false);
  assert.equal(calls.includes("requestPermissions"), false);
});

await test("requestPermission:false never prompts when permission is undetermined", async () => {
  const { deps, calls } = makeDeps();
  const result = await notifications.registerForMatchNotifications(deps, {
    requestPermission: false,
  });
  assert.equal(result.status, "permission_denied");
  assert.equal(result.didRequestPermission, false);
  assert.equal(calls.includes("requestPermissions"), false);
  assert.equal(calls.some((c) => c.startsWith("token:")), false);
});

await test("blocked permission (canAskAgain:false) avoids repeated prompt", async () => {
  const { deps, calls } = makeDeps({
    getPermissions: async () => {
      calls.push("getPermissions");
      return { status: "denied", canAskAgain: false };
    },
  });
  const result = await notifications.registerForMatchNotifications(deps);
  assert.equal(result.status, "permission_denied");
  assert.equal(result.canAskAgain, false);
  assert.equal(result.didRequestPermission, false);
  assert.equal(calls.includes("requestPermissions"), false);
  assert.match(result.message, /Settings/i);
});

await test("unsupported platform returns safely without prompting or fetching token", async () => {
  const { deps, calls } = makeDeps({ platformOS: "web" });
  const result = await notifications.registerForMatchNotifications(deps);
  assert.equal(result.status, "unsupported_platform");
  assert.equal(result.token, null);
  assert.deepEqual(calls, []);
});

await test("emulator/simulator returns unsupported_device without prompting", async () => {
  const { deps, calls } = makeDeps({ isDevice: false });
  const result = await notifications.registerForMatchNotifications(deps);
  assert.equal(result.status, "unsupported_device");
  assert.equal(result.token, null);
  assert.deepEqual(calls, []);
});

await test("missing projectId returns missing_project_id without prompting", async () => {
  const { deps, calls } = makeDeps({ getProjectId: () => null });
  const result = await notifications.registerForMatchNotifications(deps);
  assert.equal(result.status, "missing_project_id");
  assert.equal(result.token, null);
  assert.deepEqual(calls, []);
});

await test("declined permission skips token retrieval", async () => {
  const { deps, calls } = makeDeps({
    requestPermissions: async () => {
      calls.push("requestPermissions");
      return { status: "denied", canAskAgain: true };
    },
  });
  const result = await notifications.registerForMatchNotifications(deps);
  assert.equal(result.status, "permission_denied");
  assert.equal(result.didRequestPermission, true);
  assert.equal(result.token, null);
  assert.equal(calls.some((c) => c.startsWith("token:")), false);
});

await test("channel creation failure returns token_error safely", async () => {
  const { deps, calls } = makeDeps({
    setAndroidChannel: async () => {
      throw new Error("channel failed");
    },
  });
  const result = await notifications.registerForMatchNotifications(deps);
  assert.equal(result.status, "token_error");
  assert.equal(result.token, null);
  assert.deepEqual(calls, []);
});

await test("token retrieval errors and empty tokens fail safely without leaking details", async () => {
  const secretErr = "secret-service-account-failure";
  const { deps: throwingDeps } = makeDeps({
    getExpoPushToken: async () => {
      throw new Error(secretErr);
    },
  });
  const res1 = await notifications.registerForMatchNotifications(throwingDeps);
  assert.equal(res1.status, "token_error");
  assert.equal(res1.token, null);
  assert.equal(res1.message.includes(secretErr), false);

  const { deps: emptyDeps } = makeDeps({
    getExpoPushToken: async () => "   ",
  });
  const res2 = await notifications.registerForMatchNotifications(emptyDeps);
  assert.equal(res2.status, "token_error");
  assert.equal(res2.token, null);
});

await test("listeners deliver foreground and tap events and clean up idempotently", () => {
  let receivedHandler = null;
  let responseHandler = null;
  let removedCount = 0;
  const received = [];
  const tapped = [];

  const cleanup = notifications.attachNotificationListeners(
    {
      addReceivedListener: (cb) => {
        receivedHandler = cb;
        return {
          remove: () => {
            removedCount += 1;
            throw new Error("safe teardown error");
          },
        };
      },
      addResponseListener: (cb) => {
        responseHandler = cb;
        return {
          remove: () => {
            removedCount += 1;
          },
        };
      },
    },
    {
      onReceived: (p) => received.push(p),
      onResponse: (p) => tapped.push(p),
    }
  );

  receivedHandler({ title: "Wicket!", body: "Gone!", data: { matchId: "demo" } });
  responseHandler({ data: { matchId: "demo" } });
  assert.equal(received.length, 1);
  assert.equal(tapped.length, 1);

  cleanup();
  cleanup();
  assert.equal(removedCount, 2);
});

await test("extractMatchIdFromNotificationData accepts valid IDs and rejects unsafe values", () => {
  assert.equal(
    notifications.extractMatchIdFromNotificationData({ matchId: "demo" }),
    "demo"
  );
  assert.equal(
    notifications.extractMatchIdFromNotificationData({ matchId: "match_01-a" }),
    "match_01-a"
  );
  assert.equal(
    notifications.extractMatchIdFromNotificationData({ matchId: "../admin" }),
    null
  );
  assert.equal(
    notifications.extractMatchIdFromNotificationData({ matchId: 123 }),
    null
  );
  assert.equal(notifications.extractMatchIdFromNotificationData(null), null);
});

await test("stored preferences and foreground behavior helpers match SDK 58 contract", () => {
  assert.deepEqual(notifications.parseStoredNotificationPrefs(null), {
    enabled: false,
    permissionRequested: false,
  });
  assert.deepEqual(notifications.parseStoredNotificationPrefs("not-json"), {
    enabled: false,
    permissionRequested: false,
  });
  assert.deepEqual(
    notifications.parseStoredNotificationPrefs(
      JSON.stringify({ enabled: true, permissionRequested: true })
    ),
    { enabled: true, permissionRequested: true }
  );

  const on = notifications.buildNotificationBehavior(true);
  assert.deepEqual(on, {
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  });
  assert.equal("shouldShowAlert" in on, false);
});

await test("push sync key deduplicates identical registrations and detects user/token/pref changes", () => {
  const k1 = notifications.buildPushSyncKey({
    userId: "user-1",
    token: "ExponentPushToken[abc12345]",
    enabled: true,
  });
  assert.equal(
    notifications.shouldSyncPushToken(k1, {
      userId: "user-1",
      token: "ExponentPushToken[abc12345]",
      enabled: true,
    }),
    false
  );
  assert.equal(
    notifications.shouldSyncPushToken(k1, {
      userId: "user-1",
      token: "ExponentPushToken[refreshed99]",
      enabled: true,
    }),
    true
  );
  assert.equal(
    notifications.shouldSyncPushToken(k1, {
      userId: "user-2",
      token: "ExponentPushToken[abc12345]",
      enabled: true,
    }),
    true
  );
  assert.equal(
    notifications.shouldSyncPushToken(k1, {
      userId: "user-1",
      token: "ExponentPushToken[abc12345]",
      enabled: false,
    }),
    true
  );
  assert.equal(notifications.shouldSyncPushToken(k1, null), false);
});

await test("token refresh listener fires callback and cleans up idempotently", () => {
  let cb = null;
  let calls = 0;
  let removed = 0;
  const cleanup = notifications.attachPushTokenRefreshListener(
    (listener) => {
      cb = listener;
      return {
        remove: () => {
          removed += 1;
        },
      };
    },
    () => {
      calls += 1;
    }
  );
  cb();
  cb();
  assert.equal(calls, 2);
  cleanup();
  cleanup();
  assert.equal(removed, 1);
});

console.log(`\nALL ${passed} MOBILE NOTIFICATION TESTS PASSED`);
