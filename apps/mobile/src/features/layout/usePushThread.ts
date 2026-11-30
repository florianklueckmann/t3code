import { StackActions, useNavigation } from "@react-navigation/native";

import { startOpeningDetail } from "./workspace/useSelectWorkspaceDetail";

/** Opens a thread over the current page so Back returns to it: drilling in, not selecting. */
export function usePushThread() {
  const navigation = useNavigation();
  return (params: { readonly environmentId: string; readonly threadId: string }) => {
    startOpeningDetail({ name: "Thread", params });
    navigation.dispatch(StackActions.push("Thread", params));
  };
}
