// Certaines caméras n'annoncent pas dans leur en-tête H.264 (SPS) que les images arrivent dans l'ordre.
// Le décodeur du navigateur en met alors en réserve et l'image saccade à chaque image clé.
// On complète l'en-tête (bitstream_restriction) dans le segment d'initialisation MP4, sans ré-encodage.

class BitReader {
  pos = 0;
  constructor(readonly bits: number[]) {}
  u(n: number): number {
    let value = 0;
    for (let i = 0; i < n; i++) {
      if (this.pos >= this.bits.length) throw new Error('SPS tronqué');
      value = value * 2 + this.bits[this.pos++]!;
    }
    return value;
  }
  // Exp-Golomb (les variantes signées occupent les mêmes bits)
  ue(): number {
    let zeros = 0;
    while (this.u(1) === 0) if (++zeros > 31) throw new Error('SPS invalide');
    return 2 ** zeros - 1 + this.u(zeros);
  }
}

const ueBits = (value: number): number[] => {
  const binary = (value + 1).toString(2);
  return [...'0'.repeat(binary.length - 1), ...binary].map(Number);
};

function skipHrd(r: BitReader): void {
  const count = r.ue() + 1;
  r.u(8);
  for (let i = 0; i < count; i++) {
    r.ue();
    r.ue();
    r.u(1);
  }
  r.u(20);
}

// Renvoie le SPS complété, ou null s'il n'y a rien à changer
export function patchSps(sps: Buffer): Buffer | null {
  const rbsp: number[] = [];
  for (let i = 1; i < sps.length; i++) {
    if (sps[i] === 3 && i >= 3 && sps[i - 1] === 0 && sps[i - 2] === 0) continue;
    rbsp.push(sps[i]!);
  }
  const r = new BitReader(rbsp.flatMap((byte) => [7, 6, 5, 4, 3, 2, 1, 0].map((shift) => (byte >> shift) & 1)));

  const profile = r.u(8);
  r.u(16);
  r.ue();
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(profile)) {
    if (r.ue() === 3) r.u(1);
    r.ue();
    r.ue();
    r.u(1);
    if (r.u(1)) return null; // matrices de quantification : cas non géré
  }
  r.ue();
  const pocType = r.ue();
  if (pocType === 0) r.ue();
  else if (pocType === 1) {
    r.u(1);
    r.ue();
    r.ue();
    for (let i = r.ue(); i > 0; i--) r.ue();
  }
  const refFrames = r.ue();
  // Avec une seule image de référence il n'y a pas de réordonnancement possible ; sinon on ne touche à rien
  if (refFrames !== 1) return null;
  r.u(1);
  r.ue();
  r.ue();
  if (!r.u(1)) r.u(1);
  r.u(1);
  if (r.u(1)) for (let i = 0; i < 4; i++) r.ue();
  if (!r.u(1)) return null; // pas de VUI
  if (r.u(1) && r.u(8) === 255) r.u(32);
  if (r.u(1)) r.u(1);
  if (r.u(1)) {
    r.u(4);
    if (r.u(1)) r.u(24);
  }
  if (r.u(1)) {
    r.ue();
    r.ue();
  }
  if (r.u(1)) {
    r.u(32);
    r.u(32);
    r.u(1);
  }
  const nalHrd = r.u(1);
  if (nalHrd) skipHrd(r);
  const vclHrd = r.u(1);
  if (vclHrd) skipHrd(r);
  if (nalHrd || vclHrd) r.u(1);
  r.u(1);
  const flagPos = r.pos;
  if (r.u(1)) return null; // déjà renseigné

  const bits = [
    ...r.bits.slice(0, flagPos),
    1, // bitstream_restriction_flag
    1, // motion_vectors_over_pic_boundaries_flag
    ...ueBits(0),
    ...ueBits(0),
    ...ueBits(16),
    ...ueBits(16),
    ...ueBits(0), // max_num_reorder_frames
    ...ueBits(refFrames), // max_dec_frame_buffering
    1, // bit d'arrêt
  ];
  while (bits.length % 8) bits.push(0);

  const out: number[] = [sps[0]!];
  let zeros = 0;
  for (let i = 0; i < bits.length; i += 8) {
    const byte = bits.slice(i, i + 8).reduce((acc, bit) => acc * 2 + bit, 0);
    if (zeros >= 2 && byte <= 3) {
      out.push(3);
      zeros = 0;
    }
    zeros = byte === 0 ? zeros + 1 : 0;
    out.push(byte);
  }
  return Buffer.from(out);
}

// Boîtes MP4 menant à la configuration H.264, avec la taille de l'en-tête propre à chacune
const PARENTS: Record<string, number> = { moov: 8, trak: 8, mdia: 8, minf: 8, stbl: 8, stsd: 16, avc1: 86 };

function patchAvcC(box: Buffer): Buffer {
  // En-tête (8), configuration (5), nombre de SPS (1), longueur (2), SPS
  if ((box[13]! & 0x1f) !== 1) return box;
  const length = box.readUInt16BE(14);
  const patched = patchSps(box.subarray(16, 16 + length));
  if (!patched) return box;
  const out = Buffer.concat([box.subarray(0, 16), patched, box.subarray(16 + length)]);
  out.writeUInt32BE(out.length, 0);
  out.writeUInt16BE(patched.length, 14);
  return out;
}

function patchBoxes(data: Buffer): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= data.length) {
    const size = data.readUInt32BE(offset);
    if (size < 8 || offset + size > data.length) break;
    let box = data.subarray(offset, offset + size);
    const type = box.toString('latin1', 4, 8);
    const header = PARENTS[type];
    if (type === 'avcC') box = patchAvcC(box);
    else if (header) {
      box = Buffer.concat([box.subarray(0, header), patchBoxes(box.subarray(header))]);
      box.writeUInt32BE(box.length, 0);
    }
    parts.push(box);
    offset += size;
  }
  parts.push(data.subarray(offset));
  return Buffer.concat(parts);
}

// SPS d'origine (précédé de sa longueur sur 4 octets), tel que la caméra le répète à chaque image clé
function inbandSps(init: Buffer): Buffer | null {
  const at = init.indexOf('avcC');
  if (at < 0) return null;
  const length = init.readUInt16BE(at + 10);
  return Buffer.concat([Buffer.from([0, 0]), init.subarray(at + 10, at + 12 + length)]);
}

// Remplace chaque répétition par un message SEI de remplissage de même taille : le décodeur garde l'en-tête corrigé
function hideSps(segment: Buffer, sps: Buffer): Buffer {
  let at = segment.indexOf(sps);
  if (at < 0) return segment;
  const out = Buffer.from(segment);
  const length = sps.length - 4;
  let payload = length - 4;
  while (3 + Math.floor(payload / 255) + 1 + payload > length) payload--;
  const sei = Buffer.alloc(length, 0xff);
  let i = 0;
  sei[i++] = 0x06; // NAL SEI
  sei[i++] = 0x03; // filler_payload
  for (let rest = payload; rest >= 255; rest -= 255) sei[i++] = 0xff;
  sei[i] = payload % 255;
  sei[length - 1] = 0x80;
  for (; at >= 0; at = segment.indexOf(sps, at + sps.length)) sei.copy(out, at + 4);
  return out;
}

// Traite les blocs fMP4 d'un direct, le premier étant le segment d'initialisation ; format inattendu = bloc inchangé
export function createSpsFixer(): (data: Buffer) => Buffer {
  let first = true;
  let sps: Buffer | null = null;
  return (data) => {
    try {
      if (!first) return sps ? hideSps(data, sps) : data;
      first = false;
      const patched = patchBoxes(data);
      if (!patched.equals(data)) sps = inbandSps(data);
      return patched;
    } catch {
      return data;
    }
  };
}
