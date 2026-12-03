declare module 'react-native' {
  export interface TurboModule {
    getConstants?(): Record<string, unknown>;
  }

  export interface EventSubscription {
    remove(): void;
  }

  export namespace CodegenTypes {
    export type EventEmitter<T> = (listener: (event: T) => void) => EventSubscription;
    export type Int32 = number;
    export type Double = number;
    export type Float = number;
  }

  export const TurboModuleRegistry: {
    get<T extends TurboModule>(name: string): T | null;
    getEnforcing<T extends TurboModule>(name: string): T;
  };
}
