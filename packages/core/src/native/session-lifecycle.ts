/**
 * Typed session lifecycle state machine separating pre-login and post-login
 * kernel service tiers.
 *
 * State progression:
 *   idle -> wrapper-loaded -> engine-init -> session-created
 *        -> logged-in -> logged-out -> destroyed
 *
 * Automatically runs post-login teardowns (e.g. `Msg`, `Group`, `Buddy`,
 * `RichMedia`, `AI` subscriptions and account isolates) on logout, account
 * switch, or session destruction while preserving pre-login tier observers
 * (`Engine`, `Login`, `System`, `DeviceInfo`, `StartupSessionWrapper`).
 */

import type {
  AccountIdentity,
  EffectDisposer,
  NodeIQQNTWrapperEngineLike,
  NodeIQQNTWrapperSessionLike,
  SessionLifecycleEvents,
  WrapperExports,
} from "@y7nt/sdk";
import { getServiceBaseName, type ListenerTier } from "./multicast-hub";

export type SessionLifecycleState =
  | "idle"
  | "wrapper-loaded"
  | "engine-init"
  | "session-created"
  | "logged-in"
  | "logged-out"
  | "destroyed";

const PRE_LOGIN_BASE_NAMES = new Set<string>([
  "Engine",
  "Login",
  "System",
  "DeviceInfo",
  "StartupSessionWrapper",
  "NodeIQQNTWrapperEngine",
  "NodeIQQNTStartupSessionWrapper",
]);

/**
 * Classifies a kernel service or wrapper class into `"pre-login"` or
 * `"post-login"` lifecycle tier.
 */
export function classifyServiceTier(serviceName: string): ListenerTier {
  const trimmed = serviceName.trim();
  if (PRE_LOGIN_BASE_NAMES.has(trimmed)) {
    return "pre-login";
  }
  const base = getServiceBaseName(trimmed);
  if (PRE_LOGIN_BASE_NAMES.has(base)) {
    return "pre-login";
  }
  return "post-login";
}

export interface LoginTransitionInput extends AccountIdentity {
  session: NodeIQQNTWrapperSessionLike;
}

export interface LogoutTransitionInput {
  uin?: string;
  uid?: string;
  reason?: string;
}

export interface SessionLifecycleOptions {
  /** Invoked whenever post-login tier resources should be torn down. */
  onTeardownPostLogin?: (identity?: Partial<AccountIdentity> & { reason?: string }) => void;
  /** Invoked whenever pre-login tier resources should be torn down (destroy/dispose). */
  onTeardownPreLogin?: () => void;
  /** Invoked if a lifecycle observer or disposer throws. */
  onError?: (error: unknown, event: string) => void;
}

type LifecycleEventKey = keyof SessionLifecycleEvents;

/**
 * Deterministic state machine tracking `wrapper.node` engine/session/account
 * transitions and tier-scoped cleanup disposers.
 */
export class SessionLifecycleMachine {
  private currentState: SessionLifecycleState = "idle";
  private currentWrapper?: WrapperExports;
  private currentEngine?: NodeIQQNTWrapperEngineLike;
  private currentSession?: NodeIQQNTWrapperSessionLike;
  private currentAccount?: AccountIdentity;

  private readonly handlers = new Map<
    LifecycleEventKey,
    Set<(...args: unknown[]) => unknown>
  >();
  private readonly postLoginDisposers: EffectDisposer[] = [];
  private readonly preLoginDisposers: EffectDisposer[] = [];
  private readonly options: SessionLifecycleOptions;

  constructor(options: SessionLifecycleOptions = {}) {
    this.options = options;
  }

  public get state(): SessionLifecycleState {
    return this.currentState;
  }

  public get wrapper(): WrapperExports | undefined {
    return this.currentWrapper;
  }

  public get engine(): NodeIQQNTWrapperEngineLike | undefined {
    return this.currentEngine;
  }

  public get session(): NodeIQQNTWrapperSessionLike | undefined {
    return this.currentSession;
  }

  public get account(): AccountIdentity | undefined {
    return this.currentAccount;
  }

  public isLoggedIn(): boolean {
    return this.currentState === "logged-in" && this.currentAccount !== undefined;
  }

  public getServiceTier(serviceName: string): ListenerTier {
    return classifyServiceTier(serviceName);
  }

  public onLifecycle<K extends LifecycleEventKey>(
    event: K,
    handler: NonNullable<SessionLifecycleEvents[K]>,
  ): EffectDisposer {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    const fn = handler as unknown as (...args: unknown[]) => unknown;
    set.add(fn);

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      set?.delete(fn);
    };
  }

  /** Registers a cleanup callback executed on logout, account switch, or session destroy. */
  public registerPostLoginDisposer(dispose: EffectDisposer): EffectDisposer {
    this.postLoginDisposers.push(dispose);
    return () => {
      const idx = this.postLoginDisposers.indexOf(dispose);
      if (idx >= 0) {
        this.postLoginDisposers.splice(idx, 1);
      }
    };
  }

  /** Registers a cleanup callback executed on session destroy or host dispose. */
  public registerPreLoginDisposer(dispose: EffectDisposer): EffectDisposer {
    this.preLoginDisposers.push(dispose);
    return () => {
      const idx = this.preLoginDisposers.indexOf(dispose);
      if (idx >= 0) {
        this.preLoginDisposers.splice(idx, 1);
      }
    };
  }

  public onWrapperLoaded(wrapper: WrapperExports): void {
    this.currentWrapper = wrapper;
    if (this.currentState === "idle" || this.currentState === "destroyed") {
      this.currentState = "wrapper-loaded";
    }
    this.emit("onWrapperLoaded", wrapper);
  }

  public onWrapperEngineInit(engine: NodeIQQNTWrapperEngineLike): void {
    this.currentEngine = engine;
    if (
      this.currentState === "idle" ||
      this.currentState === "wrapper-loaded" ||
      this.currentState === "destroyed"
    ) {
      this.currentState = "engine-init";
    }
    this.emit("onWrapperEngineInit", engine);
  }

  public onSessionCreated(
    session: NodeIQQNTWrapperSessionLike,
    uinOrIdentity?: string | Partial<AccountIdentity>,
  ): void {
    const sessionChanged =
      this.currentSession !== undefined && this.currentSession !== session;
    if (sessionChanged && this.currentAccount) {
      this.onLogout({
        uin: this.currentAccount.uin,
        uid: this.currentAccount.uid,
        reason: "new-session",
      });
    }
    this.currentSession = session;
    const identity: Partial<AccountIdentity> | undefined =
      typeof uinOrIdentity === "string"
        ? { uin: uinOrIdentity }
        : uinOrIdentity;
    if (this.currentState !== "logged-in" || sessionChanged) {
      this.currentState = "session-created";
    }
    this.emit("onSessionCreated", session, identity);
  }

  public onLogin(input: LoginTransitionInput): void {
    // Tear down previous post-login tier on account switch OR same-UIN re-login on a new session.
    if (
      this.currentState === "logged-in" &&
      this.currentAccount &&
      (this.currentAccount.uin !== input.uin || this.currentSession !== input.session)
    ) {
      this.onLogout({
        uin: this.currentAccount.uin,
        uid: this.currentAccount.uid,
        reason:
          this.currentAccount.uin !== input.uin
            ? "account-switch"
            : "re-login",
      });
    }

    const identity: AccountIdentity = {
      uin: input.uin,
      uid: input.uid,
      nick: input.nick,
      sessionId:
        input.sessionId ??
        (typeof input.session.getSessionId === "function"
          ? input.session.getSessionId()
          : undefined),
    };

    this.currentSession = input.session;
    this.currentAccount = identity;
    this.currentState = "logged-in";
    this.emit("onLogin", identity, input.session);
  }

  public onLogout(input: LogoutTransitionInput = {}): void {
    const identity: Partial<AccountIdentity> & { reason?: string } = {
      uin: input.uin ?? this.currentAccount?.uin,
      uid: input.uid ?? this.currentAccount?.uid,
      nick: this.currentAccount?.nick,
      sessionId: this.currentAccount?.sessionId,
      reason: input.reason,
    };

    this.currentAccount = undefined;
    this.currentState = "logged-out";
    this.runPostLoginTeardown(identity);
    this.emit("onLogout", identity);
  }

  public onSessionDestroyed(identity?: Partial<AccountIdentity>): void {
    const effectiveIdentity: Partial<AccountIdentity> | undefined =
      identity ?? this.currentAccount;

    if (this.currentAccount) {
      this.currentAccount = undefined;
      this.runPostLoginTeardown({
        ...effectiveIdentity,
        reason: "session-destroyed",
      });
    } else if (this.postLoginDisposers.length > 0 || this.options.onTeardownPostLogin) {
      this.runPostLoginTeardown({
        ...effectiveIdentity,
        reason: "session-destroyed",
      });
    }

    this.currentSession = undefined;
    this.currentState = "destroyed";
    this.runPreLoginTeardown();
    this.emit("onSessionDestroyed", effectiveIdentity);
  }

  public dispose(): void {
    if (this.currentState !== "destroyed") {
      this.runPostLoginTeardown({
        ...this.currentAccount,
        reason: "host-dispose",
      });
      this.runPreLoginTeardown();
    }
    this.handlers.clear();
    this.currentAccount = undefined;
    this.currentSession = undefined;
  }

  private runPostLoginTeardown(
    identity?: Partial<AccountIdentity> & { reason?: string },
  ): void {
    const list = this.postLoginDisposers.splice(0).reverse();
    for (const dispose of list) {
      try {
        void dispose();
      } catch (err) {
        this.options.onError?.(err, "post-login-teardown");
      }
    }
    try {
      this.options.onTeardownPostLogin?.(identity);
    } catch (err) {
      this.options.onError?.(err, "onTeardownPostLogin");
    }
  }

  private runPreLoginTeardown(): void {
    const list = this.preLoginDisposers.splice(0).reverse();
    for (const dispose of list) {
      try {
        void dispose();
      } catch (err) {
        this.options.onError?.(err, "pre-login-teardown");
      }
    }
    try {
      this.options.onTeardownPreLogin?.();
    } catch (err) {
      this.options.onError?.(err, "onTeardownPreLogin");
    }
  }

  private emit<K extends LifecycleEventKey>(
    event: K,
    ...args: Parameters<NonNullable<SessionLifecycleEvents[K]>>
  ): void {
    const set = this.handlers.get(event);
    if (!set || set.size === 0) {
      return;
    }
    for (const fn of [...set]) {
      try {
        fn(...args);
      } catch (err) {
        this.options.onError?.(err, event);
      }
    }
  }
}
