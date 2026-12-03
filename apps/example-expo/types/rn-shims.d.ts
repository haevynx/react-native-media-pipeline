declare module 'react' {
  export type ReactNode = unknown;
  export function useEffect(
    effect: () => undefined | (() => void),
    deps?: readonly unknown[],
  ): void;
  export function useRef<T>(initialValue: T): { current: T };
  export function useState<T>(
    initialState: T | (() => T),
  ): [T, (value: T | ((prev: T) => T)) => void];
  export function useCallback<T extends (...args: never[]) => unknown>(
    callback: T,
    deps: readonly unknown[],
  ): T;
}

declare module 'react/jsx-runtime' {
  export function jsx(
    type: unknown,
    props: Record<string, unknown>,
    key?: string | number,
  ): unknown;
  export function jsxs(
    type: unknown,
    props: Record<string, unknown>,
    key?: string | number,
  ): unknown;
  export const Fragment: unique symbol;
}

declare module 'react-native' {
  export type ViewStyle = Record<string, unknown>;
  export type TextStyle = Record<string, unknown>;
  export interface ComponentProps {
    key?: string | number;
    style?: ViewStyle | TextStyle | Array<ViewStyle | TextStyle | undefined>;
    children?: unknown;
    onPress?: () => void;
    testID?: string;
    contentContainerStyle?: ViewStyle;
  }
  export function SafeAreaView(props: ComponentProps): unknown;
  export function ScrollView(props: ComponentProps): unknown;
  export function View(props: ComponentProps): unknown;
  export function Text(props: ComponentProps): unknown;
  export function Pressable(props: ComponentProps): unknown;
  export const StyleSheet: {
    create<T extends Record<string, ViewStyle | TextStyle>>(styles: T): T;
  };
}
