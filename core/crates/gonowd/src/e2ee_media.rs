//! Bounded E2EE v2 media upload/download caches and chunked RPC response sealing.

use std::collections::{HashMap, HashSet};

use gonow_crypto::{
    CryptoError, Direction, Envelope, FrameKind, MediaReassembler, SessionCipher,
    MAX_MEDIA_CHUNK_BYTES, SESSION_ID_BYTES,
};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::rpc_data::RpcResponse;
use crate::rpc_terminal::{query_param, split_path_query};
use crate::runtime::DaemonState;

pub(crate) const MAX_MEDIA_UPLOADS: usize = 32;
pub(crate) const MAX_MEDIA_DOWNLOAD_CACHE: usize = 4;
pub(crate) const MAX_MEDIA_DOWNLOAD_CACHE_BYTES: usize = 16 * 1024 * 1024;

pub(crate) struct MediaUploadEntry {
    pub(crate) last_used: u64,
    pub(crate) reasm: MediaReassembler,
}

pub(crate) struct MediaDownloadEntry {
    pub(crate) digest: [u8; 32],
    pub(crate) total_bytes: usize,
    pub(crate) last_used: u64,
    pub(crate) chunks: Vec<Envelope>,
    pub(crate) served: HashSet<u32>,
}

pub(crate) fn evict_media_uploads(
    uploads: &mut HashMap<([u8; SESSION_ID_BYTES], String), MediaUploadEntry>,
    valid_sids: &HashMap<[u8; SESSION_ID_BYTES], impl Sized>,
) {
    uploads.retain(|(sid, _), _| valid_sids.contains_key(sid));
    while uploads.len() >= MAX_MEDIA_UPLOADS {
        let Some(oldest_key) = uploads
            .iter()
            .min_by_key(|(_, entry)| entry.last_used)
            .map(|(k, _)| k.clone())
        else {
            break;
        };
        uploads.remove(&oldest_key);
    }
}

pub(crate) fn evict_media_downloads(
    downloads: &mut HashMap<([u8; SESSION_ID_BYTES], String), MediaDownloadEntry>,
    valid_sids: &HashMap<[u8; SESSION_ID_BYTES], impl Sized>,
    incoming_bytes: usize,
) {
    downloads.retain(|(sid, _), _| valid_sids.contains_key(sid));
    let mut cached_bytes: usize = downloads.values().map(|e| e.total_bytes).sum();
    while downloads.len() >= MAX_MEDIA_DOWNLOAD_CACHE
        || cached_bytes.saturating_add(incoming_bytes) > MAX_MEDIA_DOWNLOAD_CACHE_BYTES
    {
        let Some((oldest_key, freed)) = downloads
            .iter()
            .min_by_key(|(_, entry)| entry.last_used)
            .map(|(k, e)| (k.clone(), e.total_bytes))
        else {
            break;
        };
        downloads.remove(&oldest_key);
        cached_bytes = cached_bytes.saturating_sub(freed);
    }
}

pub(crate) struct MediaChunkRequest<'a> {
    pub(crate) sid: [u8; SESSION_ID_BYTES],
    pub(crate) access_seq: u64,
    pub(crate) stream_id: &'a str,
    pub(crate) bytes: &'a [u8],
    pub(crate) chunk_index: u32,
}

pub(crate) fn fetch_or_seal_media_chunk(
    downloads: &mut HashMap<([u8; SESSION_ID_BYTES], String), MediaDownloadEntry>,
    cipher: &mut SessionCipher,
    next_h2c_seq: &mut u64,
    req: MediaChunkRequest<'_>,
) -> Result<Envelope, CryptoError> {
    let MediaChunkRequest { sid, access_seq, stream_id, bytes, chunk_index } = req;
    let expected_total = if bytes.is_empty() {
        1u32
    } else {
        u32::try_from(bytes.len().div_ceil(MAX_MEDIA_CHUNK_BYTES))
            .map_err(|_| CryptoError::MediaLimitExceeded)?
    };
    if chunk_index >= expected_total {
        return Err(CryptoError::InvalidMediaChunk(format!(
            "chunkIndex {chunk_index} out of bounds for totalChunks {expected_total}"
        )));
    }
    let digest: [u8; 32] = Sha256::digest(bytes).into();
    let key = (sid, stream_id.to_owned());

    let can_reuse = chunk_index > 0
        && downloads.get(&key).is_some_and(|e| {
            e.digest == digest && !e.served.contains(&chunk_index) && (chunk_index as usize) < e.chunks.len()
        });
    if !can_reuse {
        downloads.remove(&key);
        let mut cached_bytes: usize = downloads.values().map(|e| e.total_bytes).sum();
        while downloads.len() >= MAX_MEDIA_DOWNLOAD_CACHE
            || cached_bytes.saturating_add(bytes.len()) > MAX_MEDIA_DOWNLOAD_CACHE_BYTES
        {
            let Some((oldest_key, freed)) = downloads
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(k, e)| (k.clone(), e.total_bytes))
            else {
                break;
            };
            downloads.remove(&oldest_key);
            cached_bytes = cached_bytes.saturating_sub(freed);
        }
        let start_seq = *next_h2c_seq;
        let envs = cipher.seal_media_chunks(Direction::H2c, start_seq, stream_id, bytes)?;
        let count = u64::try_from(envs.len()).map_err(|_| CryptoError::InvalidSeq)?;
        *next_h2c_seq = start_seq.checked_add(count).ok_or(CryptoError::InvalidSeq)?;
        downloads.insert(
            key.clone(),
            MediaDownloadEntry {
                digest,
                total_bytes: bytes.len(),
                last_used: access_seq,
                chunks: envs,
                served: HashSet::new(),
            },
        );
    }

    let entry = downloads
        .get_mut(&key)
        .ok_or_else(|| CryptoError::InvalidMediaChunk("missing media cache entry".to_owned()))?;
    entry.last_used = access_seq;
    entry.served.insert(chunk_index);
    let env = entry
        .chunks
        .get(chunk_index as usize)
        .cloned()
        .ok_or_else(|| CryptoError::InvalidMediaChunk("chunk index unavailable".to_owned()))?;
    if entry.served.len() >= entry.chunks.len() {
        downloads.remove(&key);
    }
    Ok(env)
}

pub(crate) fn media_stream_id(path_and_query: &str) -> String {
    let (path, query) = split_path_query(path_and_query);
    let resource_path = query_param(query, "path").unwrap_or_default();
    let machine = query_param(query, "machine").unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(path.as_bytes());
    hasher.update(b"|");
    hasher.update(machine.as_bytes());
    hasher.update(b"|");
    hasher.update(resource_path.as_bytes());
    let digest = hex::encode(hasher.finalize());
    format!("media_{}", &digest[..16])
}

pub(crate) fn parse_chunk_param(path_and_query: &str) -> Result<Option<u32>, ()> {
    let (_, query) = split_path_query(path_and_query);
    let Some(raw) = query_param(query, "chunk") else {
        return Ok(None);
    };
    raw.parse::<u32>().map(Some).map_err(|_| ())
}

pub(crate) fn seal_rpc_or_media(
    state: &DaemonState,
    sid: &str,
    rpc_stream_id: &str,
    path_and_query: &str,
    rpc: &RpcResponse,
) -> Result<Envelope, CryptoError> {
    let chunk_param = match parse_chunk_param(path_and_query) {
        Ok(val) => val,
        Err(()) => {
            let err_rpc = RpcResponse::json(400, &json!({ "ok": false, "code": "invalid_media_chunk", "error": "invalid chunk index" }));
            let payload = serde_json::to_vec(&err_rpc.to_e2ee_payload()).unwrap_or_else(|_| b"{}".to_vec());
            return state.e2ee.seal_h2c(sid, FrameKind::RpcRes, rpc_stream_id, &payload);
        }
    };
    let is_image = rpc.status == 200 && rpc.content_type.starts_with("image/");
    let should_chunk = is_image && (chunk_param.is_some() || rpc.body.len() > MAX_MEDIA_CHUNK_BYTES);
    if should_chunk {
        let idx = chunk_param.unwrap_or(0);
        let stream_id = media_stream_id(path_and_query);
        return match state.e2ee.seal_media_chunk_h2c(sid, &stream_id, &rpc.body, idx) {
            Ok(env) => Ok(env),
            Err(CryptoError::InvalidMediaChunk(msg)) => {
                let err_rpc = RpcResponse::json(400, &json!({ "ok": false, "code": "invalid_media_chunk", "error": msg }));
                let payload = serde_json::to_vec(&err_rpc.to_e2ee_payload()).unwrap_or_else(|_| b"{}".to_vec());
                state.e2ee.seal_h2c(sid, FrameKind::RpcRes, rpc_stream_id, &payload)
            }
            Err(err) => Err(err),
        };
    }
    let payload = serde_json::to_vec(&rpc.to_e2ee_payload()).unwrap_or_else(|_| b"{}".to_vec());
    state.e2ee.seal_h2c(sid, FrameKind::RpcRes, rpc_stream_id, &payload)
}
