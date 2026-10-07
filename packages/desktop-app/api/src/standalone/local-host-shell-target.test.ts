import {
  LocalHostShellTargetReceiver,
  LocalHostTargetError,
  parseLocalHostTargetRequest,
} from './local-host-shell-target';

describe('owned background host target receiver', () => {
  const authorized = async () => undefined;
  const make = () => {
    const native = {
      capture: jest.fn().mockResolvedValue('actual-native-png'),
      click: jest.fn().mockResolvedValue(undefined),
      dispose: jest.fn().mockResolvedValue(undefined),
    };
    const create = jest.fn().mockResolvedValue(native);
    return { native, create, receiver: new LocalHostShellTargetReceiver(create) };
  };
  it('rejects unknown input and arbitrary target/launch fields', () => {
    for (const input of [
      null,
      [],
      { action: 'focus' },
      { action: 'open', url: 'file:///private' },
      { action: 'open', owner_id: 'owner' },
      { action: 'view', target_id: 'window-1' },
    ])
      expect(() => parseLocalHostTargetRequest(input)).toThrow(LocalHostTargetError);
  });
  it('serializes duplicate opens and confines capture/disposal to the bound owner', async () => {
    const { receiver, create, native } = make();
    const [one, two] = await Promise.all([
      receiver.execute('owner', { action: 'open' }, authorized),
      receiver.execute('owner', { action: 'open' }, authorized),
    ]);
    expect(one).toEqual(two);
    expect(create).toHaveBeenCalledTimes(1);
    await expect(
      receiver.execute('other', { action: 'view', target_id: one.target_id }, authorized)
    ).rejects.toMatchObject({ status: 403 });
    expect(native.capture).not.toHaveBeenCalled();
    const viewed = await receiver.execute(
      'owner',
      { action: 'view', target_id: one.target_id },
      authorized
    );
    expect(viewed.image_base64).toBe('actual-native-png');
    expect(
      (await receiver.execute('owner', { action: 'close', target_id: one.target_id }, authorized))
        .state
    ).toBe('closed');
    await expect(
      receiver.execute('owner', { action: 'view', target_id: one.target_id }, authorized)
    ).rejects.toMatchObject({ status: 404 });
    await receiver.dispose();
    expect(native.dispose).toHaveBeenCalledTimes(1);
  });
  it('accepts only bounded content clicks and denies wrong or revoked owners before dispatch', async () => {
    const { receiver, native } = make();
    const opened = await receiver.execute('owner', { action: 'open' }, authorized);
    const input = { action: 'click', target_id: opened.target_id, x: 30, y: 40 };
    for (const bad of [
      { ...input, focus: true },
      { ...input, x: -1 },
      { ...input, y: 8192 },
      { ...input, x: 1.5 },
      { ...input, x: '30' },
      { ...input, target_id: 'os-window-1' },
    ])
      expect(() => parseLocalHostTargetRequest(bad)).toThrow(LocalHostTargetError);
    const request = parseLocalHostTargetRequest(input);
    await expect(receiver.execute('other', request, authorized)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      receiver.execute('owner', request, async () => {
        throw new LocalHostTargetError(401, 'revoked');
      })
    ).rejects.toMatchObject({ status: 401 });
    expect(native.click).not.toHaveBeenCalled();
    expect(await receiver.execute('owner', request, authorized)).toMatchObject({
      input_dispatched: true,
      target_id: opened.target_id,
    });
    expect(native.click).toHaveBeenCalledWith(30, 40);
    await receiver.dispose();
  });
  it('rechecks queued authorization before capture after an earlier open completes', async () => {
    const { native } = make();
    let release!: () => void;
    const blocked = new Promise<void>(resolve => {
      release = resolve;
    });
    const receiver = new LocalHostShellTargetReceiver(async () => {
      await blocked;
      return native;
    });
    let revoked = false;
    const open = receiver.execute('owner', { action: 'open' }, authorized);
    const queued = receiver.execute('owner', { action: 'open' }, async () => {
      if (revoked) throw new LocalHostTargetError(401, 'revoked');
    });
    revoked = true;
    release();
    await open;
    await expect(queued).rejects.toMatchObject({ status: 401 });
    expect(native.capture).not.toHaveBeenCalled();
    await receiver.dispose();
  });
  it('denies a revoked owner at execution time before launch and survives the denial', async () => {
    const { receiver, create } = make();
    await expect(
      receiver.execute('owner', { action: 'open' }, async () => {
        throw new LocalHostTargetError(401, 'revoked');
      })
    ).rejects.toMatchObject({ status: 401 });
    expect(create).not.toHaveBeenCalled();
    await receiver.execute('owner', { action: 'open' }, authorized);
    await receiver.dispose();
    await expect(receiver.execute('owner', { action: 'open' }, authorized)).rejects.toMatchObject({
      status: 503,
    });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
