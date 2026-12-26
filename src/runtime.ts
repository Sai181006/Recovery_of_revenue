import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApplication } from './application.ts';
import { createLlmReplyReader } from './adapters/llm-reply-reader.ts';
import type { RuntimeConfig } from './config.ts';
import { defaultPolicy } from './default-policy.ts';
import { createHttpApp } from './http-app.ts';
import { systemClock, type Clock, type Telemetry } from './ports.ts';
import { seedDemoFixtures } from './seeding.ts';
import { Store } from './store.ts';

export type RuntimeDependencies = {
  clock?: Clock;
  telemetry?: Telemetry;
};

export function createRuntime(config: RuntimeConfig, dependencies: RuntimeDependencies = {}) {
  mkdirSync(dirname(config.dataPath), { recursive: true });
  const repository = new Store(config.dataPath);
  const application = createApplication({
    repository,
    clock: dependencies.clock ?? systemClock,
    ...(dependencies.telemetry ? { telemetry: dependencies.telemetry } : {}),
    ...(config.replyLlm ? { replyBackup: createLlmReplyReader(config.replyLlm) } : {}),
    webhookSecret: config.webhookEnabled ? config.webhookSecret : '',
    webhookContext: config.webhookContext,
    policy: { ...defaultPolicy, timezone: config.timezone },
  });
  if (config.seedFixtures) seedDemoFixtures(application);
  const server = createHttpApp({
    application,
    publicDir: config.publicDir,
    access: {
      readOnly: config.readOnly,
      adminToken: config.adminToken,
      protectData: config.mode === 'production',
    },
    readinessConfig: {
      mode: config.mode,
      readOnly: config.readOnly,
      webhookSecret: config.webhookEnabled ? config.webhookSecret : '',
      publicBaseUrl: config.publicBaseUrl,
      modelProvider: config.modelProvider,
      modelName: config.modelName,
      modelApiKey: config.modelApiKey,
    },
  });
  const clock = dependencies.clock ?? systemClock;
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = () => {
    try {
      application.pipeline.runDueWakeups(clock.now());
    } catch {
      // Rolled back, so the wakeup is still stored and the next tick retries it.
      dependencies.telemetry?.record('scheduler.failed', {});
    }
  };
  let shutdownPromise: Promise<void> | undefined;
  return {
    config,
    application,
    server,
    async listen() {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once('error', onError);
        server.listen(config.port, config.host, () => {
          server.off('error', onError);
          resolve();
        });
      });
      // Fixture data is dated in the past, so only a real deployment runs the scheduler.
      if (!config.seedFixtures) {
        tick();
        timer = setInterval(tick, 60_000);
        timer.unref();
      }
      return server.address();
    },
    shutdown() {
      shutdownPromise ??= new Promise<void>((resolve, reject) => {
        clearInterval(timer);
        const finish = (error?: Error) => {
          application.close();
          if (error) reject(error);
          else resolve();
        };
        if (!server.listening) {
          finish();
          return;
        }
        server.close((error) => finish(error));
      });
      return shutdownPromise;
    },
  };
}

export type ApplicationRuntime = ReturnType<typeof createRuntime>;
