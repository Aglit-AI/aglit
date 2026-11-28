#!/usr/bin/env python3
"""Wrap the admitted AppX in Microsoft's Store-only upload container."""
import hashlib, json, pathlib, re, stat, sys, zipfile

def digest(stream):
    value = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b''):
        value.update(block)
    return value.hexdigest()

def main():
    if sys.platform != 'win32' or len(sys.argv) != 4 or not re.fullmatch(r'[a-f0-9]{64}', sys.argv[3]):
        raise ValueError('Native Windows upload and expected digest required')
    source, target = map(pathlib.Path, sys.argv[1:3])
    expected = sys.argv[3]
    info = source.stat()
    if not source.is_absolute() or not target.is_absolute() or source.suffix != '.appx' or target.suffix != '.appxupload' or not source.is_file() or source.is_symlink() or info.st_nlink != 1 or info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT or not 0 < info.st_size < 2 * 1024**3:
        raise ValueError('Original independent AppX and new upload path required')
    with source.open('rb') as stream:
        if digest(stream) != expected:
            raise ValueError('Original AppX digest changed')
    with zipfile.ZipFile(target, 'x', compression=zipfile.ZIP_STORED, allowZip64=True) as upload:
        upload.write(source, source.name)
    with zipfile.ZipFile(target) as upload:
        if upload.namelist() != [source.name]:
            raise ValueError('Exact Store upload inventory required')
        with upload.open(source.name) as stream:
            if digest(stream) != expected:
                raise ValueError('Store upload changed its admitted AppX')
    with target.open('rb') as stream:
        sha256 = digest(stream)
    print(json.dumps({'kind':'aglit-windows-store-upload-container-v1','appxSha256':expected,'bytes':target.stat().st_size,'sha256':sha256,'published':False,'storeSigned':False}))

if __name__ == '__main__':
    main()
