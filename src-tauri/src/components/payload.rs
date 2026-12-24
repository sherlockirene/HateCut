use super::*;
impl Transfer<'_> {
    pub(super) fn unpack(&self, part: &Path, target: &Path, e: &Entry) -> Result<()> {
        let mut input = GzDecoder::new(File::open(part).map_err(io)?).take(e.size + 1);
        let mut out = File::create(target).map_err(io)?;
        let mut hash = Sha256::new();
        let mut buf = [0u8; 65536];
        let mut written = 0;
        loop {
            check_pause(self.dir, self.id, self.batch)?;
            let n = match input.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(_) => {
                    let _ = fs::remove_file(part);
                    return Err(invalid());
                }
            };
            hash.update(&buf[..n]);
            out.write_all(&buf[..n]).map_err(io)?;
            written += n as u64;
        }
        if written != e.size
            || size(part) != e.packed
            || hash
                .finalize()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
                != e.sha256
        {
            let _ = fs::remove_file(part);
            return Err(invalid());
        }
        Ok(())
    }
}
