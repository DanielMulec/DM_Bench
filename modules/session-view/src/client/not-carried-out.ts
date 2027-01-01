export type NotCarriedOut =
  | { readonly _tag: "AccessRefused" | "RequestIdUsed"; readonly detail: string }
  | { readonly _tag: "NotReached"; readonly detail: string };

export interface SharedRequestFailure {
  readonly _tag: "AccessRefused" | "RequestIdUsed" | "RpcClientError";
  readonly message: string;
}

export const notCarriedOutOf = (failure: SharedRequestFailure): NotCarriedOut => ({
  _tag: failure._tag === "RpcClientError" ? "NotReached" : failure._tag,
  detail: failure.message,
});
