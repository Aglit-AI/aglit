import * as fs from 'fs';
import * as path from 'path';
const TABLE_MAGIC = 0xdb4775248b80fb57n;
const TABLE_FOOTER_SIZE = 48;
const TABLE_BLOCK_TRAILER_SIZE = 5;
const LEVELDB_LOG_BLOCK_SIZE = 32768;
const LEVELDB_LOG_HEADER_SIZE = 7;
const WRITE_BATCH_HEADER_SIZE = 12;
const TRACK_COLLECTION_KEY_PATTERN = /col#col\.trk#\$spotify:track:([A-Za-z0-9]{22})#/;
const ALBUM_TRACK_COLLECTION_KEY_PATTERN = /col#col\.albtrk#\$spotify:track:([A-Za-z0-9]{22})#/;
const LIKED_TRACK_BY_CIT_PATTERN = /!cit#cit#\$spotify:track:([A-Za-z0-9]{22})##spotify:user:[0-9]+:collection#\x00#/;
const SPOTIFY_URI_PATTERN = /^spotify:(track|album|artist):[A-Za-z0-9]{22}$/;
const readVarint32 = (buffer, start, maxBytes = 5) => {
    let value = 0;
    let shift = 0;
    let cursor = start;
    for (let index = 0; index < maxBytes; index += 1) {
        if (cursor >= buffer.length)
            return null;
        const byte = buffer[cursor];
        cursor += 1;
        value |= (byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) {
            return { value: value >>> 0, next: cursor };
        }
        shift += 7;
    }
    return null;
};
const readVarint64 = (buffer, start) => {
    let value = 0n;
    let shift = 0n;
    let cursor = start;
    for (let index = 0; index < 10; index += 1) {
        if (cursor >= buffer.length)
            return null;
        const byte = BigInt(buffer[cursor]);
        cursor += 1;
        value |= (byte & 0x7fn) << shift;
        if ((byte & 0x80n) === 0n) {
            return { value, next: cursor };
        }
        shift += 7n;
    }
    return null;
};
const decodeSnappyBlock = (input) => {
    const header = readVarint32(input, 0);
    if (!header) {
        throw new Error('Invalid Snappy header');
    }
    const expectedLength = header.value;
    const output = Buffer.alloc(expectedLength);
    let inputOffset = header.next;
    let outputOffset = 0;
    while (inputOffset < input.length) {
        const tag = input[inputOffset];
        inputOffset += 1;
        const kind = tag & 0x03;
        if (kind === 0) {
            let literalLength = tag >>> 2;
            if (literalLength < 60) {
                literalLength += 1;
            }
            else {
                const extraLengthBytes = literalLength - 59;
                if (inputOffset + extraLengthBytes > input.length) {
                    throw new Error('Snappy literal overrun');
                }
                literalLength = 1;
                for (let index = 0; index < extraLengthBytes; index += 1) {
                    literalLength += input[inputOffset + index] << (8 * index);
                }
                inputOffset += extraLengthBytes;
            }
            if (inputOffset + literalLength > input.length ||
                outputOffset + literalLength > output.length) {
                throw new Error('Snappy literal bounds');
            }
            input.copy(output, outputOffset, inputOffset, inputOffset + literalLength);
            inputOffset += literalLength;
            outputOffset += literalLength;
            continue;
        }
        let copyLength = 0;
        let copyOffset = 0;
        if (kind === 1) {
            copyLength = 4 + ((tag >>> 2) & 0x07);
            if (inputOffset >= input.length) {
                throw new Error('Snappy copy1 bounds');
            }
            copyOffset = ((tag & 0xe0) << 3) | input[inputOffset];
            inputOffset += 1;
        }
        else if (kind === 2) {
            copyLength = 1 + (tag >>> 2);
            if (inputOffset + 1 >= input.length) {
                throw new Error('Snappy copy2 bounds');
            }
            copyOffset = input[inputOffset] | (input[inputOffset + 1] << 8);
            inputOffset += 2;
        }
        else {
            copyLength = 1 + (tag >>> 2);
            if (inputOffset + 3 >= input.length) {
                throw new Error('Snappy copy4 bounds');
            }
            copyOffset =
                input[inputOffset] |
                    (input[inputOffset + 1] << 8) |
                    (input[inputOffset + 2] << 16) |
                    (input[inputOffset + 3] << 24);
            inputOffset += 4;
        }
        if (copyOffset <= 0 || copyOffset > outputOffset || outputOffset + copyLength > output.length) {
            throw new Error('Snappy copy bounds');
        }
        for (let index = 0; index < copyLength; index += 1) {
            output[outputOffset + index] = output[outputOffset - copyOffset + index];
        }
        outputOffset += copyLength;
    }
    return outputOffset === output.length ? output : output.subarray(0, outputOffset);
};
const decodeBlockHandle = (buffer, offset) => {
    const parsedOffset = readVarint64(buffer, offset);
    if (!parsedOffset)
        return null;
    const parsedSize = readVarint64(buffer, parsedOffset.next);
    if (!parsedSize)
        return null;
    const blockOffset = Number(parsedOffset.value);
    const blockSize = Number(parsedSize.value);
    if (!Number.isFinite(blockOffset) || !Number.isFinite(blockSize))
        return null;
    return { offset: blockOffset, size: blockSize, next: parsedSize.next };
};
const readTableBlock = (tableBuffer, handle) => {
    if (handle.offset < 0 || handle.size < 0)
        return null;
    const trailerStart = handle.offset + handle.size;
    const blockEnd = trailerStart + TABLE_BLOCK_TRAILER_SIZE;
    if (blockEnd > tableBuffer.length)
        return null;
    const raw = tableBuffer.subarray(handle.offset, trailerStart);
    const compressionType = tableBuffer[trailerStart];
    if (compressionType === 0) {
        return raw;
    }
    if (compressionType === 1) {
        return decodeSnappyBlock(raw);
    }
    return null;
};
const parseInternalKey = (rawKey) => {
    if (rawKey.length < 8)
        return null;
    const tag = rawKey.readBigUInt64LE(rawKey.length - 8);
    const sequence = Number(tag >> 8n);
    if (!Number.isFinite(sequence))
        return null;
    const valueType = Number(tag & 0xffn);
    const userKey = rawKey.subarray(0, rawKey.length - 8);
    return { userKey, sequence, valueType };
};
const forEachTableEntry = (tableBuffer, onEntry) => {
    if (tableBuffer.length < TABLE_FOOTER_SIZE) {
        throw new Error('SSTable footer missing');
    }
    const footerOffset = tableBuffer.length - TABLE_FOOTER_SIZE;
    const magic = tableBuffer.readBigUInt64LE(tableBuffer.length - 8);
    if (magic !== TABLE_MAGIC) {
        throw new Error('Invalid SSTable magic');
    }
    const footer = tableBuffer.subarray(footerOffset);
    const metaIndexHandle = decodeBlockHandle(footer, 0);
    if (!metaIndexHandle) {
        throw new Error('Invalid metaindex handle');
    }
    const indexHandle = decodeBlockHandle(footer, metaIndexHandle.next);
    if (!indexHandle) {
        throw new Error('Invalid index handle');
    }
    const indexBlock = readTableBlock(tableBuffer, indexHandle);
    if (!indexBlock) {
        throw new Error('Index block decode failed');
    }
    const forEachDataBlockRecord = (dataBlock, cb) => {
        if (dataBlock.length < 4)
            return;
        const restartCount = dataBlock.readUInt32LE(dataBlock.length - 4);
        const restartAreaLength = (restartCount + 1) * 4;
        const dataEnd = dataBlock.length - restartAreaLength;
        if (dataEnd <= 0)
            return;
        let cursor = 0;
        let previousKey = Buffer.alloc(0);
        while (cursor < dataEnd) {
            const shared = readVarint32(dataBlock, cursor);
            if (!shared)
                break;
            const nonShared = readVarint32(dataBlock, shared.next);
            if (!nonShared)
                break;
            const valueLength = readVarint32(dataBlock, nonShared.next);
            if (!valueLength)
                break;
            const keyStart = valueLength.next;
            const keyEnd = keyStart + nonShared.value;
            const valueStart = keyEnd;
            const valueEnd = valueStart + valueLength.value;
            if (valueEnd > dataEnd || shared.value > previousKey.length) {
                break;
            }
            const key = Buffer.allocUnsafe(shared.value + nonShared.value);
            previousKey.copy(key, 0, 0, shared.value);
            dataBlock.copy(key, shared.value, keyStart, keyEnd);
            const value = dataBlock.subarray(valueStart, valueEnd);
            cb(key, value);
            previousKey = key;
            cursor = valueEnd;
        }
    };
    forEachDataBlockRecord(indexBlock, (_indexKey, indexValue) => {
        const dataHandle = decodeBlockHandle(indexValue, 0);
        if (!dataHandle)
            return;
        const dataBlock = readTableBlock(tableBuffer, dataHandle);
        if (!dataBlock)
            return;
        forEachDataBlockRecord(dataBlock, onEntry);
    });
};
const normalizeText = (value) => value
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const parseProtobufStrings = (buffer, depth = 0, out = []) => {
    if (depth > 4 || buffer.length === 0)
        return out;
    let cursor = 0;
    while (cursor < buffer.length) {
        const tag = readVarint64(buffer, cursor);
        if (!tag)
            break;
        cursor = tag.next;
        const wireType = Number(tag.value & 0x07n);
        if (wireType === 0) {
            const scalar = readVarint64(buffer, cursor);
            if (!scalar)
                break;
            cursor = scalar.next;
            continue;
        }
        if (wireType === 1) {
            cursor += 8;
            continue;
        }
        if (wireType === 5) {
            cursor += 4;
            continue;
        }
        if (wireType !== 2) {
            break;
        }
        const length = readVarint32(buffer, cursor);
        if (!length)
            break;
        cursor = length.next;
        const end = cursor + length.value;
        if (end > buffer.length)
            break;
        const chunk = buffer.subarray(cursor, end);
        cursor = end;
        const utf8 = chunk.toString('utf8');
        if (!utf8.includes('\uFFFD')) {
            const normalized = normalizeText(utf8);
            if (normalized && /[A-Za-z]/.test(normalized)) {
                out.push(normalized);
            }
        }
        if (chunk.length >= 4) {
            parseProtobufStrings(chunk, depth + 1, out);
        }
    }
    return out;
};
const extractMetadataFromTrackValue = (value) => {
    const strings = parseProtobufStrings(value, 0, []);
    if (strings.length === 0)
        return {};
    const firstTextAfter = (startIndex) => {
        for (let index = startIndex + 1; index < strings.length; index += 1) {
            const candidate = strings[index];
            if (!SPOTIFY_URI_PATTERN.test(candidate)) {
                return candidate;
            }
        }
        return undefined;
    };
    const trackIndex = strings.findIndex(value => /^spotify:track:[A-Za-z0-9]{22}$/.test(value));
    const albumIndex = strings.findIndex(value => /^spotify:album:[A-Za-z0-9]{22}$/.test(value));
    const artistIndexes = [];
    for (let index = 0; index < strings.length; index += 1) {
        if (/^spotify:artist:[A-Za-z0-9]{22}$/.test(strings[index])) {
            artistIndexes.push(index);
        }
    }
    const name = trackIndex >= 0 ? firstTextAfter(trackIndex) : undefined;
    const album = albumIndex >= 0 ? firstTextAfter(albumIndex) : undefined;
    const artists = [];
    for (const index of artistIndexes) {
        const artistName = firstTextAfter(index);
        if (artistName && !artists.includes(artistName)) {
            artists.push(artistName);
        }
    }
    if (!name && artists.length === 0 && !album) {
        const textOnly = strings.filter(value => !SPOTIFY_URI_PATTERN.test(value));
        return {
            name: textOnly[0],
            album: textOnly[1],
            artist: textOnly.slice(2, 5).join(', ') || undefined,
        };
    }
    return {
        name,
        album,
        artist: artists.join(', ') || undefined,
    };
};
const updateCollectionState = (target, trackUri, next) => {
    const current = target.get(trackUri);
    if (current && current.seq > next.seq)
        return;
    const metadata = next.valueType === 1 && next.value ? extractMetadataFromTrackValue(next.value) : {};
    target.set(trackUri, {
        seq: next.seq,
        valueType: next.valueType,
        latestSeenMs: next.seq,
        name: metadata.name,
        artist: metadata.artist,
        album: metadata.album,
    });
};
const readWriteBatchSlice = (buffer, offset) => {
    const length = readVarint32(buffer, offset);
    if (!length)
        return null;
    const start = length.next;
    const end = start + length.value;
    if (end > buffer.length)
        return null;
    return { slice: buffer.subarray(start, end), next: end };
};
const forEachWriteBatchOperation = (payload, onOperation) => {
    if (payload.length < WRITE_BATCH_HEADER_SIZE)
        return;
    const sequence = Number(payload.readBigUInt64LE(0));
    if (!Number.isFinite(sequence))
        return;
    const count = payload.readUInt32LE(8);
    let cursor = WRITE_BATCH_HEADER_SIZE;
    for (let index = 0; index < count && cursor < payload.length; index += 1) {
        const tag = payload[cursor];
        cursor += 1;
        const key = readWriteBatchSlice(payload, cursor);
        if (!key)
            break;
        cursor = key.next;
        if (tag === 1) {
            const value = readWriteBatchSlice(payload, cursor);
            if (!value)
                break;
            cursor = value.next;
            onOperation(key.slice, value.slice, 1, sequence + index);
        }
        else if (tag === 0) {
            onOperation(key.slice, undefined, 0, sequence + index);
        }
        else {
            break;
        }
    }
};
const forEachLevelDbLogWriteBatch = (logBuffer, onBatch) => {
    let offset = 0;
    let fragmented = null;
    while (offset + LEVELDB_LOG_HEADER_SIZE <= logBuffer.length) {
        const blockOffset = offset % LEVELDB_LOG_BLOCK_SIZE;
        const blockRemaining = LEVELDB_LOG_BLOCK_SIZE - blockOffset;
        if (blockRemaining < LEVELDB_LOG_HEADER_SIZE) {
            offset += blockRemaining;
            continue;
        }
        const length = logBuffer.readUInt16LE(offset + 4);
        const recordType = logBuffer[offset + 6];
        const recordStart = offset + LEVELDB_LOG_HEADER_SIZE;
        const recordEnd = recordStart + length;
        if (recordEnd > logBuffer.length || length + LEVELDB_LOG_HEADER_SIZE > blockRemaining) {
            offset += blockRemaining;
            fragmented = null;
            continue;
        }
        const payload = logBuffer.subarray(recordStart, recordEnd);
        if (recordType === 1) {
            onBatch(payload);
            fragmented = null;
        }
        else if (recordType === 2) {
            fragmented = [Buffer.from(payload)];
        }
        else if (recordType === 3) {
            if (fragmented) {
                fragmented.push(Buffer.from(payload));
            }
        }
        else if (recordType === 4) {
            if (fragmented) {
                fragmented.push(Buffer.from(payload));
                onBatch(Buffer.concat(fragmented));
            }
            fragmented = null;
        }
        offset = recordEnd;
    }
};
export const readCollectionStateFromLevelDbSources = (sources) => {
    const trk = new Map();
    const albtrk = new Map();
    const likedTracksByCit = new Map();
    let filesScanned = 0;
    let logFilesScanned = 0;
    let parseErrors = 0;
    const applyCollectionMutation = (userKey, value, valueType, sequence) => {
        const keyText = userKey.toString('latin1');
        const trkMatch = keyText.match(TRACK_COLLECTION_KEY_PATTERN);
        if (trkMatch) {
            updateCollectionState(trk, `spotify:track:${trkMatch[1]}`, {
                seq: sequence,
                valueType,
                value,
            });
            return;
        }
        const albtrkMatch = keyText.match(ALBUM_TRACK_COLLECTION_KEY_PATTERN);
        if (albtrkMatch) {
            updateCollectionState(albtrk, `spotify:track:${albtrkMatch[1]}`, {
                seq: sequence,
                valueType,
                value,
            });
            return;
        }
        const likedByCitMatch = keyText.match(LIKED_TRACK_BY_CIT_PATTERN);
        if (likedByCitMatch) {
            updateCollectionState(likedTracksByCit, `spotify:track:${likedByCitMatch[1]}`, {
                seq: sequence,
                valueType,
            });
        }
    };
    for (const source of sources) {
        let files = [];
        try {
            files = fs.readdirSync(source.dirPath).sort();
        }
        catch {
            continue;
        }
        for (const fileName of files) {
            const filePath = path.join(source.dirPath, fileName);
            if (fileName.endsWith('.ldb')) {
                let tableBuffer;
                try {
                    tableBuffer = fs.readFileSync(filePath);
                }
                catch {
                    parseErrors += 1;
                    continue;
                }
                try {
                    forEachTableEntry(tableBuffer, (internalKey, value) => {
                        const parsed = parseInternalKey(internalKey);
                        if (!parsed)
                            return;
                        applyCollectionMutation(parsed.userKey, value, parsed.valueType, parsed.sequence);
                    });
                    filesScanned += 1;
                }
                catch {
                    parseErrors += 1;
                }
            }
            else if (fileName.endsWith('.log')) {
                let logBuffer;
                try {
                    logBuffer = fs.readFileSync(filePath);
                }
                catch {
                    parseErrors += 1;
                    continue;
                }
                try {
                    forEachLevelDbLogWriteBatch(logBuffer, payload => {
                        forEachWriteBatchOperation(payload, (userKey, value, valueType, seq) => {
                            applyCollectionMutation(userKey, value, valueType, seq);
                        });
                    });
                    logFilesScanned += 1;
                }
                catch {
                    parseErrors += 1;
                }
            }
        }
    }
    return {
        trk,
        albtrk,
        likedTracksByCit,
        filesScanned,
        logFilesScanned,
        parseErrors,
    };
};
