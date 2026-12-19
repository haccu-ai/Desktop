# Model provenance

HACCU Desktop does not select or download a default conversation model. Conversation models are explicitly selected through the local picker or configured hosted provider. The fixed assets below support CPU project embeddings and explicitly configured image-understanding/transcription roles. Model files remain external verified dependencies, not bundled application weights.

The following identities are copied from the shipped `config/model-downloads.json`. Acquisition verifies the exact byte count and SHA-256. An acquired model is not thereby qualified for a role; the role also requires its accepted runtime qualification.

## embedding-model

- Repository: `leliuga/all-MiniLM-L6-v2-GGUF`
- Pinned revision: `ddf2e25d5b8530422e7b14aa39f33a657ff9aec0`
- File: `all-MiniLM-L6-v2.Q8_0.gguf`
- Bytes: `25008064`
- SHA-256: `e5ec722e8c82dc4ffaf965175ca472f5da3f97b695590b5b0780bdbfa29bcaf3`
- Source: <https://huggingface.co/leliuga/all-MiniLM-L6-v2-GGUF/resolve/ddf2e25d5b8530422e7b14aa39f33a657ff9aec0/all-MiniLM-L6-v2.Q8_0.gguf>

## image-model

- Repository: `ggml-org/gemma-4-E2B-it-GGUF`
- Pinned revision: `b4243c156154b6dca9324415f8c7ccc098b4aed1`
- File: `gemma-4-E2B-it-Q4_0.gguf`
- Bytes: `2841481184`
- SHA-256: `8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52`
- Source: <https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/b4243c156154b6dca9324415f8c7ccc098b4aed1/gemma-4-E2B-it-Q4_0.gguf>

## image-projector

- Repository: `ggml-org/gemma-4-E2B-it-GGUF`
- Pinned revision: `b4243c156154b6dca9324415f8c7ccc098b4aed1`
- File: `mmproj-gemma-4-E2B-it-Q8_0.gguf`
- Bytes: `557368064`
- SHA-256: `9406f99c16d68cda4f1f0552192dcc99021ea1fc6d2fd50b1dc3ccf30d04b292`
- Source: <https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/b4243c156154b6dca9324415f8c7ccc098b4aed1/mmproj-gemma-4-E2B-it-Q8_0.gguf>

## asr-model

- Repository: `ggml-org/Qwen3-ASR-0.6B-GGUF`
- Pinned revision: `928ab958557df9aa2ef1c93e0e83c7ad0933fae2`
- File: `Qwen3-ASR-0.6B-Q8_0.gguf`
- Bytes: `804749248`
- SHA-256: `bca259818b50ca7c4c05e9bdb35a5dc04fa039653a6d6f3f0f331f96f6aa1971`
- Source: <https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/928ab958557df9aa2ef1c93e0e83c7ad0933fae2/Qwen3-ASR-0.6B-Q8_0.gguf>

## asr-projector

- Repository: `ggml-org/Qwen3-ASR-0.6B-GGUF`
- Pinned revision: `928ab958557df9aa2ef1c93e0e83c7ad0933fae2`
- File: `mmproj-Qwen3-ASR-0.6B-Q8_0.gguf`
- Bytes: `214392480`
- SHA-256: `41a342b5e4c514e968cb756de6cd1b7be39eff43c44c57a2ef5fc6522e36603d`
- Source: <https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/928ab958557df9aa2ef1c93e0e83c7ad0933fae2/mmproj-Qwen3-ASR-0.6B-Q8_0.gguf>

## Source declarations

The pinned MiniLM and Gemma GGUF model cards declare `apache-2.0`. The pinned Qwen ASR GGUF card identifies `Qwen/Qwen3-ASR-0.6B` as its base model but does not itself declare a licence. The base-model card at revision `5eb144179a02acc5e5ba31e748d22b0cf3e303b0` declares `apache-2.0`; that base declaration is recorded separately and is not presented as a licence file found in the quantization repository. Preserve the corresponding model-card attribution and actual upstream notice evidence in the release inventory.

User-supplied local models and selected hosted models are not assigned the licences of these fixed assets. GGUF structure or hardware fit does not establish a user-supplied model's permissions. Hosted services apply their own terms to the selected service/model.
