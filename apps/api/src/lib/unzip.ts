import {inflateRawSync} from "node:zlib";

const EOCD_SIG = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/**
 * Extracts the first entry of a ZIP archive (stored or deflated).
 * Sizes are read from the central directory, so archives written with
 * data descriptors are supported. ZIP64 and encryption are not.
 */
export function extractFirstZipEntry(zip: Buffer): Buffer {
    const eocd = zip.lastIndexOf(EOCD_SIG);
    if (eocd < 0) throw new Error("Invalid ZIP: end of central directory not found");

    const cd = zip.readUInt32LE(eocd + 16);
    if (zip.readUInt32LE(cd) !== CENTRAL_SIG) throw new Error("Invalid ZIP: bad central directory");
    const method = zip.readUInt16LE(cd + 10);
    const compressedSize = zip.readUInt32LE(cd + 20);
    const localOffset = zip.readUInt32LE(cd + 42);

    if (zip.readUInt32LE(localOffset) !== LOCAL_SIG) throw new Error("Invalid ZIP: bad local header");
    const dataStart = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
    const data = zip.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) return data;
    if (method === 8) return inflateRawSync(data);
    throw new Error(`Unsupported ZIP compression method ${method}`);
}
