
type LegacySubscription = {
  unsubscribe?: () => Promise<boolean>;
};

type LegacyWorker = {
  scriptURL?: string;
};

type LegacyRegistration = {
  active?: LegacyWorker | null;
  installing?: LegacyWorker | null;
  waiting?: LegacyWorker | null;
  pushManager?: {
    getSubscription?: () => Promise<LegacySubscription | null>;
  };
  unregister?: () => Promise<boolean>;
};

type LegacyServiceWorkers = {
  getRegistrations?: () => Promise<LegacyRegistration[]>;
};

function browserServiceWorkers(): LegacyServiceWorkers | null {
  if (typeof navigator === "undefined") return null;
  const workers = (navigator as Navigator & { serviceWorker?: LegacyServiceWorkers })
    .serviceWorker;
  return workers ?? null;
}

function isLegacyKinWorker(registration: LegacyRegistration): boolean {
  return [registration.active, registration.installing, registration.waiting].some(
    (worker) => {
      if (typeof worker?.scriptURL !== "string") return false;
      try {
        return new URL(worker.scriptURL).pathname === "/sw.js";
      } catch {
        return false;
      }
    },
  );
}

export async function cleanupLegacyWebPush(
  workers: LegacyServiceWorkers | null = browserServiceWorkers(),
): Promise<void> {
  if (!workers?.getRegistrations) return;
  let registrations: LegacyRegistration[];
  try {
    registrations = await workers.getRegistrations();
  } catch {
    return;
  }
  await Promise.all(
    registrations.filter(isLegacyKinWorker).map(async (registration) => {
      try {
        const subscription = await registration.pushManager?.getSubscription?.();
        await subscription?.unsubscribe?.();
      } catch {
        // The subscription was already gone.
      }
      try {
        await registration.unregister?.();
      } catch {
        // The worker was already gone.
      }
    }),
  );
}
