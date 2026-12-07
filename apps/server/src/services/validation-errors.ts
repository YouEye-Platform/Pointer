import { z } from "zod";

export type ValidationErrorBody = {
  error: { formErrors: string[]; fieldErrors: Record<string, string[]> };
};

// The 400 body a management route answers an invalid request body with:
// issues on the whole body under formErrors, the others under the name of
// the top-level field they belong to.
export function validationErrorBody(error: z.ZodError): ValidationErrorBody {
  const { formErrors, fieldErrors } = z.flattenError(error);
  return { error: { formErrors, fieldErrors: fieldErrors as Record<string, string[]> } };
}
