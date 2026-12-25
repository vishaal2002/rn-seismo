import {isRecording, now, recordDispatch} from './recorder';

/**
 * Wraps a root reducer (Redux, or any `(state, action) => state` reducer) and
 * records the time spent inside it per action type. Subscribers, selectors
 * and the re-render that follows are not included.
 */
export function instrumentReducer<S, A extends {type: string}>(reducer: (state: S | undefined, action: A) => S): (state: S | undefined, action: A) => S {
  return (state, action) => {
    if (!isRecording()) return reducer(state, action);
    const start = now();
    try {
      return reducer(state, action);
    } finally {
      recordDispatch(String(action.type), now() - start);
    }
  };
}
