export type NotCarriedOut =
  | { readonly _tag: "AccessRefused"; readonly detail: string }
  | { readonly _tag: "NotReached" | "RequestIdUsed" };

export interface SharedRequestFailure {
  readonly _tag: "AccessRefused" | "RequestIdUsed" | "RpcClientError";
  readonly message: string;
}

export const notCarriedOutOf = ({ _tag, message }: SharedRequestFailure): NotCarriedOut => {
  switch (_tag) {
    case "AccessRefused":
      return { _tag, detail: message };
    case "RequestIdUsed":
      return { _tag };
    case "RpcClientError":
      return { _tag: "NotReached" };
  }
};
