import { type SignatureCopy, signatureCopyFor } from "./copy-signature.ts";
import { useLocale } from "./react.ts";

export { type CameraCopy, type SignatureCopy, signatureCopyFor } from "./copy-signature.ts";

export function useSignatureCopy(): SignatureCopy {
  return signatureCopyFor(useLocale());
}
