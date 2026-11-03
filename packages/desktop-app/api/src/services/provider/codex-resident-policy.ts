/** Transport lifetime only. Request admission and native capability checks still own authority. */
export function usesResidentCodexOwner(): boolean {
  return process.env.AGLIT_LOCAL_GUEST === '1' ||
    process.env.NODE_ENV === 'development' && Boolean(process.env.AGLIT_DEV_COMPUTER_USE_ROOT);
}
