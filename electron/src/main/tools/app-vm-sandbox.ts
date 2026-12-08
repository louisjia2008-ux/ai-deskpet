import { VmSandbox } from './vm-sandbox';

type AppVmSandboxOptions = ConstructorParameters<typeof VmSandbox>[0] & {
  isPackaged: boolean;
  isolatedProfile: boolean;
  profileRoot: string;
};

/** Isolated profiles never discover or control the user's shared machine. */
export const createAppVmSandbox = (options: AppVmSandboxOptions): VmSandbox => {
  const { isPackaged, isolatedProfile, profileRoot, ...sandboxOptions } = options;
  const enabled = !isolatedProfile && (isPackaged || process.env.DESKPET_E2E_VM === '1');
  return new VmSandbox({
    ...sandboxOptions,
    // Folder-only VM actions must also stay within the isolated profile.
    userHome: isolatedProfile ? profileRoot : sandboxOptions.userHome,
    // Apply this last so neither the development switch nor an injected executor can bypass isolation.
    ...(enabled ? {} : { exec: null }),
  });
};
