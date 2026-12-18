/**
 * `@ValidateIf(present)` skips validation only for `undefined`, so an explicit `null` is still
 * validated and rejected (unlike `@IsOptional`, which skips both).
 */
export const present = (_: unknown, value: unknown): boolean => value !== undefined;
