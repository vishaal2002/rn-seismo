import {Profiler, useEffect, useRef, type ReactNode} from 'react';
import {StyleSheet, View, type GestureResponderEvent} from 'react-native';

import {startAnalyzer} from './controller';
import {noteTouchTarget} from './inputTiming';
import {attachNavigation} from './pilot';
import {SCREEN_TREE_ID, isEnabled, isRecording, onProfilerRender, recordTouch, setEnabled} from './recorder';
import type {AnalyzerConfig, NavigationLike} from './types';

type SeismoProps = Readonly<{
  children: ReactNode;
  /** The ref you pass to NavigationContainer, or Expo Router's useNavigationContainerRef(). Names screens and re-opens them. */
  navigation?: NavigationLike;
  /** Read once on mount. */
  config?: AnalyzerConfig;
}>;

/**
 * Wrap your app once, around the navigator. When disabled (release builds by
 * default) it renders children untouched and adds no views or profilers.
 */
export function Seismo({children, navigation, config}: SeismoProps) {
  const enabled = config?.enabled ?? __DEV__;
  if (!enabled) return children;
  return <ActiveSeismo navigation={navigation} config={config}>{children}</ActiveSeismo>;
}

function ActiveSeismo({children, navigation, config}: SeismoProps) {
  const initial = useRef(config);
  // Enabled before children render, so <Profiled> wraps from the first render and never remounts its subtree.
  if (!isEnabled()) setEnabled(true, initial.current?.bufferSize);
  useEffect(() => startAnalyzer({...initial.current, enabled: true}), []);
  useEffect(() => (navigation ? attachNavigation(navigation) : undefined), [navigation]);

  return (
    <View style={styles.fill} collapsable={false} onStartShouldSetResponderCapture={captureTouch}>
      <Profiler id={SCREEN_TREE_ID} onRender={onProfilerRender}>
        {children}
      </Profiler>
    </View>
  );
}

// Observes the touch without claiming it: returning false lets the real target respond.
function captureTouch(event: GestureResponderEvent): boolean {
  if (isRecording()) {
    const {pageX, pageY} = event.nativeEvent;
    recordTouch(Number.isFinite(pageX) ? pageX : null, Number.isFinite(pageY) ? pageY : null);
    noteTouchTarget(event);
  }
  return false;
}

/** Times a subtree on its own so slow renders name it. Nested regions are fine. */
export function Profiled({id, children}: Readonly<{id: string; children: ReactNode}>) {
  if (!isEnabled()) return children;
  return (
    <Profiler id={id === SCREEN_TREE_ID ? `${id} (region)` : id} onRender={onProfilerRender}>
      {children}
    </Profiler>
  );
}

const styles = StyleSheet.create({
  fill: {flex: 1},
});
