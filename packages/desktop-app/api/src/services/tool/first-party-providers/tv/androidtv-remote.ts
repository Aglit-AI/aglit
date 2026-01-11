import crypto from 'crypto';
import EventEmitter from 'events';
import os from 'os';
import tls from 'tls';

// @ts-ignore - node-forge doesn't have TypeScript types
import forge from 'node-forge';
import protobufjs from 'protobufjs';

type RemoteCert = {
  key: string;
  cert: string;
};

type PairingOptions = {
  host: string;
  port: number;
  serviceName: string;
  cert?: RemoteCert;
  code: string;
};

type RemoteOptions = {
  host: string;
  port: number;
  cert: RemoteCert;
};

const PAIRING_PROTO = `syntax = "proto3";
package pairing;

enum RoleType {
  ROLE_TYPE_UNKNOWN = 0;
  ROLE_TYPE_INPUT = 1;
  ROLE_TYPE_OUTPUT = 2;
  UNRECOGNIZED = -1;
}

message PairingRequest {
  string client_name = 2;
  string service_name = 1;
}

message PairingRequestAck {
  string server_name = 1;
}

message PairingEncoding {
  enum EncodingType {
      ENCODING_TYPE_UNKNOWN = 0;
      ENCODING_TYPE_ALPHANUMERIC = 1;
      ENCODING_TYPE_NUMERIC = 2;
      ENCODING_TYPE_HEXADECIMAL = 3;
      ENCODING_TYPE_QRCODE = 4;
      UNRECOGNIZED = -1;
  }
  EncodingType type = 1;
  uint32 symbol_length = 2;
}

message PairingOption {
  repeated PairingEncoding input_encodings = 1;
  repeated PairingEncoding output_encodings = 2;
  RoleType preferred_role = 3;
}

message PairingConfiguration {
  PairingEncoding encoding = 1;
  RoleType client_role = 2;
}

message PairingConfigurationAck {

}

message PairingSecret {
  bytes secret = 1;
}

message PairingSecretAck {
  bytes secret = 1;
}

message PairingMessage {
  enum Status {
    UNKNOWN = 0;
    STATUS_OK = 200;
    STATUS_ERROR = 400;
    STATUS_BAD_CONFIGURATION = 401;
    STATUS_BAD_SECRET = 402;
    UNRECOGNIZED = -1;
  }
  int32 protocol_version = 1;
  Status status = 2;
  int32 request_case = 3;
  PairingRequest pairing_request = 10;
  PairingRequestAck pairing_request_ack = 11;
  PairingOption pairing_option = 20;
  PairingConfiguration pairing_configuration = 30;
  PairingConfigurationAck pairing_configuration_ack = 31;
  PairingSecret pairing_secret = 40;
  PairingSecretAck pairing_secret_ack = 41;
}
`;

const REMOTE_PROTO = `syntax = "proto3";
package remote;

message RemoteAppLinkLaunchRequest {
  string app_link = 1;
}

message RemoteResetPreferredAudioDevice {}

message RemoteSetPreferredAudioDevice {}

message RemoteAdjustVolumeLevel {}

message RemoteSetVolumeLevel {
  uint32 unknown1 = 1;
  uint32 unknown2 = 2;
  string player_model = 3;
  uint32 unknown4 = 4;
  uint32 unknown5 = 5;
  uint32 volume_max = 6;
  uint32 volume_level = 7;
  bool volume_muted = 8;
}

message RemoteStart {
  bool started = 1;
}

message RemoteVoiceEnd {}

message RemoteVoicePayload {}

message RemoteVoiceBegin {}

message RemoteTextFieldStatus {
  int32 counter_field = 1;
  string value = 2;
  int32 start = 3;
  int32 end = 4;
  int32 int5 = 5;
  string label = 6;
}

message RemoteImeShowRequest {
  RemoteTextFieldStatus remote_text_field_status = 2;
}

message RemoteEditInfo {
  int32 insert = 2;
}

message RemoteImeBatchEdit {
  int32 ime_counter = 1;
  int32 field_counter = 2;
  RemoteEditInfo edit_info = 3;
}

message RemoteAppInfo {
  int32 counter = 1;
  int32 int2 = 2;
  int32 int3 = 3;
  string int4 = 4;
  int32 int7 = 7;
  int32 int8 = 8;
  string label = 10;
  string app_package = 12;
  int32 int13 = 13;
}

message RemoteImeKeyInject {
  RemoteAppInfo app_info = 1;
  RemoteTextFieldStatus text_field_status = 2;
}

enum RemoteKeyCode {
  KEYCODE_UNKNOWN         = 0;
  KEYCODE_SOFT_LEFT       = 1;
  KEYCODE_SOFT_RIGHT      = 2;
  KEYCODE_HOME            = 3;
  KEYCODE_BACK            = 4;
  KEYCODE_CALL            = 5;
  KEYCODE_ENDCALL         = 6;
  KEYCODE_0               = 7;
  KEYCODE_1               = 8;
  KEYCODE_2               = 9;
  KEYCODE_3               = 10;
  KEYCODE_4               = 11;
  KEYCODE_5               = 12;
  KEYCODE_6               = 13;
  KEYCODE_7               = 14;
  KEYCODE_8               = 15;
  KEYCODE_9               = 16;
  KEYCODE_STAR            = 17;
  KEYCODE_POUND           = 18;
  KEYCODE_DPAD_UP         = 19;
  KEYCODE_DPAD_DOWN       = 20;
  KEYCODE_DPAD_LEFT       = 21;
  KEYCODE_DPAD_RIGHT      = 22;
  KEYCODE_DPAD_CENTER     = 23;
  KEYCODE_VOLUME_UP       = 24;
  KEYCODE_VOLUME_DOWN     = 25;
  KEYCODE_POWER           = 26;
  KEYCODE_CAMERA          = 27;
  KEYCODE_CLEAR           = 28;
  KEYCODE_A               = 29;
  KEYCODE_B               = 30;
  KEYCODE_C               = 31;
  KEYCODE_D               = 32;
  KEYCODE_E               = 33;
  KEYCODE_F               = 34;
  KEYCODE_G               = 35;
  KEYCODE_H               = 36;
  KEYCODE_I               = 37;
  KEYCODE_J               = 38;
  KEYCODE_K               = 39;
  KEYCODE_L               = 40;
  KEYCODE_M               = 41;
  KEYCODE_N               = 42;
  KEYCODE_O               = 43;
  KEYCODE_P               = 44;
  KEYCODE_Q               = 45;
  KEYCODE_R               = 46;
  KEYCODE_S               = 47;
  KEYCODE_T               = 48;
  KEYCODE_U               = 49;
  KEYCODE_V               = 50;
  KEYCODE_W               = 51;
  KEYCODE_X               = 52;
  KEYCODE_Y               = 53;
  KEYCODE_Z               = 54;
  KEYCODE_COMMA           = 55;
  KEYCODE_PERIOD          = 56;
  KEYCODE_ALT_LEFT        = 57;
  KEYCODE_ALT_RIGHT       = 58;
  KEYCODE_SHIFT_LEFT      = 59;
  KEYCODE_SHIFT_RIGHT     = 60;
  KEYCODE_TAB             = 61;
  KEYCODE_SPACE           = 62;
  KEYCODE_SYM             = 63;
  KEYCODE_EXPLORER        = 64;
  KEYCODE_ENVELOPE        = 65;
  KEYCODE_ENTER           = 66;
  KEYCODE_DEL             = 67;
  KEYCODE_GRAVE           = 68;
  KEYCODE_MINUS           = 69;
  KEYCODE_EQUALS          = 70;
  KEYCODE_LEFT_BRACKET    = 71;
  KEYCODE_RIGHT_BRACKET   = 72;
  KEYCODE_BACKSLASH       = 73;
  KEYCODE_SEMICOLON       = 74;
  KEYCODE_APOSTROPHE      = 75;
  KEYCODE_SLASH           = 76;
  KEYCODE_AT              = 77;
  KEYCODE_NUM             = 78;
  KEYCODE_HEADSETHOOK     = 79;
  KEYCODE_FOCUS           = 80;
  KEYCODE_PLUS            = 81;
  KEYCODE_MENU            = 82;
  KEYCODE_NOTIFICATION    = 83;
  KEYCODE_SEARCH          = 84;
  KEYCODE_MEDIA_PLAY_PAUSE= 85;
  KEYCODE_MEDIA_STOP      = 86;
  KEYCODE_MEDIA_NEXT      = 87;
  KEYCODE_MEDIA_PREVIOUS  = 88;
  KEYCODE_MEDIA_REWIND    = 89;
  KEYCODE_MEDIA_FAST_FORWARD = 90;
  KEYCODE_MUTE            = 91;
  KEYCODE_PAGE_UP         = 92;
  KEYCODE_PAGE_DOWN       = 93;
  KEYCODE_PICTSYMBOLS     = 94;
  KEYCODE_SWITCH_CHARSET  = 95;
  KEYCODE_BUTTON_A        = 96;
  KEYCODE_BUTTON_B        = 97;
  KEYCODE_BUTTON_C        = 98;
  KEYCODE_BUTTON_X        = 99;
  KEYCODE_BUTTON_Y        = 100;
  KEYCODE_BUTTON_Z        = 101;
  KEYCODE_BUTTON_L1       = 102;
  KEYCODE_BUTTON_R1       = 103;
  KEYCODE_BUTTON_L2       = 104;
  KEYCODE_BUTTON_R2       = 105;
  KEYCODE_BUTTON_THUMBL   = 106;
  KEYCODE_BUTTON_THUMBR   = 107;
  KEYCODE_BUTTON_START    = 108;
  KEYCODE_BUTTON_SELECT   = 109;
  KEYCODE_BUTTON_MODE     = 110;
  KEYCODE_ESCAPE          = 111;
  KEYCODE_FORWARD_DEL     = 112;
  KEYCODE_CTRL_LEFT       = 113;
  KEYCODE_CTRL_RIGHT      = 114;
  KEYCODE_CAPS_LOCK       = 115;
  KEYCODE_SCROLL_LOCK     = 116;
  KEYCODE_META_LEFT       = 117;
  KEYCODE_META_RIGHT      = 118;
  KEYCODE_FUNCTION        = 119;
  KEYCODE_SYSRQ           = 120;
  KEYCODE_BREAK           = 121;
  KEYCODE_MOVE_HOME       = 122;
  KEYCODE_MOVE_END        = 123;
  KEYCODE_INSERT          = 124;
  KEYCODE_FORWARD         = 125;
  KEYCODE_MEDIA_PLAY      = 126;
  KEYCODE_MEDIA_PAUSE     = 127;
  KEYCODE_MEDIA_CLOSE     = 128;
  KEYCODE_MEDIA_EJECT     = 129;
  KEYCODE_MEDIA_RECORD    = 130;
  KEYCODE_F1              = 131;
  KEYCODE_F2              = 132;
  KEYCODE_F3              = 133;
  KEYCODE_F4              = 134;
  KEYCODE_F5              = 135;
  KEYCODE_F6              = 136;
  KEYCODE_F7              = 137;
  KEYCODE_F8              = 138;
  KEYCODE_F9              = 139;
  KEYCODE_F10             = 140;
  KEYCODE_F11             = 141;
  KEYCODE_F12             = 142;
  KEYCODE_NUM_LOCK        = 143;
  KEYCODE_NUMPAD_0        = 144;
  KEYCODE_NUMPAD_1        = 145;
  KEYCODE_NUMPAD_2        = 146;
  KEYCODE_NUMPAD_3        = 147;
  KEYCODE_NUMPAD_4        = 148;
  KEYCODE_NUMPAD_5        = 149;
  KEYCODE_NUMPAD_6        = 150;
  KEYCODE_NUMPAD_7        = 151;
  KEYCODE_NUMPAD_8        = 152;
  KEYCODE_NUMPAD_9        = 153;
  KEYCODE_NUMPAD_DIVIDE   = 154;
  KEYCODE_NUMPAD_MULTIPLY = 155;
  KEYCODE_NUMPAD_SUBTRACT = 156;
  KEYCODE_NUMPAD_ADD      = 157;
  KEYCODE_NUMPAD_DOT      = 158;
  KEYCODE_NUMPAD_COMMA    = 159;
  KEYCODE_NUMPAD_ENTER    = 160;
  KEYCODE_NUMPAD_EQUALS   = 161;
  KEYCODE_NUMPAD_LEFT_PAREN = 162;
  KEYCODE_NUMPAD_RIGHT_PAREN = 163;
  KEYCODE_VOLUME_MUTE     = 164;
  KEYCODE_INFO            = 165;
  KEYCODE_CHANNEL_UP      = 166;
  KEYCODE_CHANNEL_DOWN    = 167;
  KEYCODE_ZOOM_IN         = 168;
  KEYCODE_ZOOM_OUT        = 169;
  KEYCODE_TV              = 170;
  KEYCODE_WINDOW          = 171;
}

enum RemoteDirection {
  UNKNOWN = 0;
  START_LONG = 1;
  END_LONG = 2;
  SHORT = 3;
}

message RemoteKeyInject {
  RemoteDirection direction = 1;
  RemoteKeyCode key_code = 2;
}

message RemotePingRequest {
  int32 val1 = 1;
}

message RemotePingResponse {
  int32 val1 = 1;
}

message RemoteConfigure {
  uint32 code1 = 1;
  DeviceInfo device_info = 2;
}

message DeviceInfo {
  string model = 1;
  string vendor = 2;
  uint32 unknown1 = 3;
  string unknown2 = 4;
  string package_name = 5;
  string app_version = 6;
}

message RemoteSetActive {
  uint32 active = 1;
}

message RemoteMessage {
  RemotePingRequest remote_ping_request = 1;
  RemotePingResponse remote_ping_response = 2;
  RemoteConfigure remote_configure = 3;
  RemoteSetActive remote_set_active = 4;
  RemoteStart remote_start = 5;
  RemoteKeyInject remote_key_inject = 6;
  RemoteSetVolumeLevel remote_set_volume_level = 7;
  RemoteAdjustVolumeLevel remote_adjust_volume_level = 8;
  RemoteImeKeyInject remote_ime_key_inject = 9;
  RemoteImeBatchEdit remote_ime_batch_edit = 10;
  RemoteImeShowRequest remote_ime_show_request = 11;
  RemoteVoiceBegin remote_voice_begin = 12;
  RemoteVoicePayload remote_voice_payload = 13;
  RemoteVoiceEnd remote_voice_end = 14;
  RemoteResetPreferredAudioDevice remote_reset_preferred_audio_device = 15;
  RemoteSetPreferredAudioDevice remote_set_preferred_audio_device = 16;
  RemoteAppLinkLaunchRequest remote_app_link_launch_request = 17;
}
`;

const pairingRoot = protobufjs.parse(PAIRING_PROTO).root;
const PairingMessage = pairingRoot.lookupType('pairing.PairingMessage');
const PairingStatus = pairingRoot.lookupEnum('pairing.PairingMessage.Status').values;
const PairingRole = pairingRoot.lookupEnum('RoleType').values;
const PairingEncodingType = pairingRoot.lookupEnum('pairing.PairingEncoding.EncodingType').values;

const remoteRoot = protobufjs.parse(REMOTE_PROTO).root;
const RemoteMessage = remoteRoot.lookupType('remote.RemoteMessage');
const RemoteKeyCode = remoteRoot.lookupEnum('remote.RemoteKeyCode').values;
const RemoteDirection = remoteRoot.lookupEnum('remote.RemoteDirection').values;

const buildDeviceLabel = (): { model: string; vendor: string } => {
  const model = os.hostname() || 'Aglit';
  return { model, vendor: 'Aglit' };
};

const createCertificate = (serviceName: string): RemoteCert => {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = `01${crypto.randomBytes(19).toString('hex')}`;
  cert.validity.notBefore = new Date();
  const expiry = new Date();
  expiry.setUTCFullYear(2099);
  cert.validity.notAfter = expiry;

  cert.setSubject([
    { name: 'commonName', value: serviceName },
    { name: 'countryName', value: 'CNT' },
    { shortName: 'ST', value: 'ST' },
    { name: 'localityName', value: 'LOC' },
    { name: 'organizationName', value: 'Aglit' },
    { shortName: 'OU', value: 'TV' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());

  return {
    cert: forge.pki.certificateToPem(cert),
    key: forge.pki.privateKeyToPem(keys.privateKey),
  };
};

const encodeDelimited = (type: protobufjs.Type, payload: Record<string, unknown>): Uint8Array => {
  const errMsg = type.verify(payload);
  if (errMsg) {
    throw new Error(errMsg);
  }
  const message = type.create(payload);
  return type.encodeDelimited(message).finish();
};

const decodeDelimited = (type: protobufjs.Type, buffer: Buffer) => {
  return type.decodeDelimited(buffer);
};

class PairingManager extends EventEmitter {
  private host: string;
  private port: number;
  private certs: RemoteCert;
  private serviceName: string;
  private chunks = Buffer.from([]);
  private client?: tls.TLSSocket;

  constructor(host: string, port: number, certs: RemoteCert, serviceName: string) {
    super();
    this.host = host;
    this.port = port;
    this.certs = certs;
    this.serviceName = serviceName;
  }

  sendCode(code: string): boolean {
    if (!this.client) {
      return false;
    }

    const clientCertificate = this.client.getCertificate() as {
      modulus: string;
      exponent: string;
    };
    const serverCertificate = this.client.getPeerCertificate() as {
      modulus: string;
      exponent: string;
    };

    const codeHex = code.replace(/^0x/i, '').trim();
    const codeBytes = Buffer.from(codeHex, 'hex');

    const hash = crypto.createHash('sha256');
    hash.update(Buffer.from(clientCertificate.modulus, 'hex'));
    hash.update(Buffer.from(clientCertificate.exponent.replace(/^0x/i, ''), 'hex'));
    hash.update(Buffer.from(serverCertificate.modulus, 'hex'));
    hash.update(Buffer.from(serverCertificate.exponent.replace(/^0x/i, ''), 'hex'));
    hash.update(Buffer.from(codeHex, 'hex'));
    const digest = hash.digest();

    if (codeBytes[0] !== digest[0]) {
      this.client.destroy(new Error('Bad Code'));
      return false;
    }

    const payload = encodeDelimited(PairingMessage, {
      pairingSecret: { secret: digest },
      status: PairingStatus.STATUS_OK,
      protocolVersion: 2,
    });
    this.client.write(payload);
    return true;
  }

  async start(): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const options = {
        key: this.certs.key,
        cert: this.certs.cert,
        port: this.port,
        host: this.host,
        rejectUnauthorized: false,
      };

      this.client = tls.connect(options);

      this.client.on('secureConnect', () => {
        const payload = encodeDelimited(PairingMessage, {
          pairingRequest: {
            serviceName: this.serviceName,
            clientName: buildDeviceLabel().model,
          },
          status: PairingStatus.STATUS_OK,
          protocolVersion: 2,
        });
        this.client?.write(payload);
      });

      this.client.on('data', data => {
        this.chunks = Buffer.concat([this.chunks, Buffer.from(data)]);

        if (this.chunks.length === 0 || this.chunks.readInt8(0) !== this.chunks.length - 1) {
          return;
        }

        const message = decodeDelimited(PairingMessage, this.chunks) as any;
        if (message.status !== PairingStatus.STATUS_OK) {
          this.client?.destroy(new Error(String(message.status)));
          return;
        }

        if (message.pairingRequestAck) {
          const payload = encodeDelimited(PairingMessage, {
            pairingOption: {
              preferredRole: PairingRole.ROLE_TYPE_INPUT,
              inputEncodings: [
                {
                  type: PairingEncodingType.ENCODING_TYPE_HEXADECIMAL,
                  symbolLength: 6,
                },
              ],
            },
            status: PairingStatus.STATUS_OK,
            protocolVersion: 2,
          });
          this.client?.write(payload);
        } else if (message.pairingOption) {
          const payload = encodeDelimited(PairingMessage, {
            pairingConfiguration: {
              clientRole: PairingRole.ROLE_TYPE_INPUT,
              encoding: {
                type: PairingEncodingType.ENCODING_TYPE_HEXADECIMAL,
                symbolLength: 6,
              },
            },
            status: PairingStatus.STATUS_OK,
            protocolVersion: 2,
          });
          this.client?.write(payload);
        } else if (message.pairingConfigurationAck) {
          this.emit('secret');
        } else if (message.pairingSecretAck) {
          this.client?.destroy();
        }
        this.chunks = Buffer.from([]);
      });

      this.client.on('close', hasError => {
        if (hasError) {
          reject(false);
        } else {
          resolve(true);
        }
      });

      this.client.on('error', error => {
        reject(error);
      });
    });
  }
}

class RemoteManager extends EventEmitter {
  private host: string;
  private port: number;
  private certs: RemoteCert;
  private chunks = Buffer.from([]);
  private client?: tls.TLSSocket;
  private readyResolve?: () => void;
  private readyPromise?: Promise<void>;

  constructor(host: string, port: number, certs: RemoteCert) {
    super();
    this.host = host;
    this.port = port;
    this.certs = certs;
  }

  async start(): Promise<void> {
    this.readyPromise = new Promise(resolve => {
      this.readyResolve = resolve;
    });

    return new Promise((resolve, reject) => {
      const options = {
        key: this.certs.key,
        cert: this.certs.cert,
        port: this.port,
        host: this.host,
        rejectUnauthorized: false,
      };

      this.client = tls.connect(options);

      this.client.setTimeout(10000);
      this.client.on('timeout', () => {
        this.client?.destroy();
      });

      this.client.on('secureConnect', () => {
        resolve();
      });

      this.client.on('data', data => {
        this.chunks = Buffer.concat([this.chunks, Buffer.from(data)]);

        if (this.chunks.length === 0 || this.chunks.readInt8(0) !== this.chunks.length - 1) {
          return;
        }

        const message = decodeDelimited(RemoteMessage, this.chunks) as any;
        if (message.remoteConfigure) {
          const { model, vendor } = buildDeviceLabel();
          const payload = encodeDelimited(RemoteMessage, {
            remoteConfigure: {
              code1: 622,
              deviceInfo: {
                model,
                vendor,
                unknown1: 1,
                unknown2: '1',
                packageName: 'aglit-tv-remote',
                appVersion: '1.0.0',
              },
            },
          });
          this.client?.write(payload);
          this.readyResolve?.();
        } else if (message.remoteSetActive) {
          const payload = encodeDelimited(RemoteMessage, {
            remoteSetActive: { active: 622 },
          });
          this.client?.write(payload);
        } else if (message.remotePingRequest) {
          const payload = encodeDelimited(RemoteMessage, {
            remotePingResponse: { val1: message.remotePingRequest.val1 },
          });
          this.client?.write(payload);
        }

        this.chunks = Buffer.from([]);
      });

      this.client.on('close', () => {
        this.emit('close');
      });

      this.client.on('error', error => {
        reject(error);
      });
    });
  }

  async waitReady(timeoutMs = 3000): Promise<void> {
    if (!this.readyPromise) {
      return;
    }
    await Promise.race([
      this.readyPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Remote ready timeout')), timeoutMs)),
    ]);
  }

  sendKey(keyCode: number, direction: number): void {
    const payload = encodeDelimited(RemoteMessage, {
      remoteKeyInject: {
        keyCode,
        direction,
      },
    });
    this.client?.write(payload);
  }

  sendAppLink(appLink: string): void {
    const payload = encodeDelimited(RemoteMessage, {
      remoteAppLinkLaunchRequest: { appLink },
    });
    this.client?.write(payload);
  }

  stop(): void {
    this.client?.destroy();
  }
}

export const AndroidTvRemote = {
  RemoteKeyCode,
  RemoteDirection,
};

export const pairAndroidTvRemote = async (options: PairingOptions): Promise<RemoteCert> => {
  const cert = options.cert ?? createCertificate(options.serviceName);
  const pairingManager = new PairingManager(options.host, options.port, cert, options.serviceName);

  const secretPromise = new Promise<void>(resolve => {
    pairingManager.once('secret', () => resolve());
  });

  const pairingPromise = pairingManager.start();
  await secretPromise;
  pairingManager.sendCode(options.code);
  await pairingPromise;

  return cert;
};

export const sendAndroidTvRemoteKey = async (
  options: RemoteOptions,
  keyCode: number,
  direction: number
): Promise<void> => {
  const remote = new RemoteManager(options.host, options.port, options.cert);
  await remote.start();
  await remote.waitReady();
  remote.sendKey(keyCode, direction);
  await new Promise(resolve => setTimeout(resolve, 150));
  remote.stop();
};

export const sendAndroidTvRemoteAppLink = async (
  options: RemoteOptions,
  appLink: string
): Promise<void> => {
  const remote = new RemoteManager(options.host, options.port, options.cert);
  await remote.start();
  await remote.waitReady();
  remote.sendAppLink(appLink);
  await new Promise(resolve => setTimeout(resolve, 150));
  remote.stop();
};

export const createAndroidTvRemoteSession = async (options: RemoteOptions) => {
  const remote = new RemoteManager(options.host, options.port, options.cert);
  await remote.start();
  await remote.waitReady();
  return {
    sendKey: (keyCode: number, direction: number) => remote.sendKey(keyCode, direction),
    sendAppLink: (appLink: string) => remote.sendAppLink(appLink),
    close: () => remote.stop(),
  };
};
