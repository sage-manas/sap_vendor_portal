import React, { useState, useRef } from 'react';
import { UploadCloud, File, Trash2, Loader2, AlertCircle } from 'lucide-react';

export default function FileUploadZone({
  // Set by a FieldCard wrapping this — the file input is the labelable
  // control, so the id lands there even though it is visually hidden. That is
  // what makes clicking the field's label open the picker.
  id,
  label = "Upload Document", 
  onUploadComplete, 
  onFileRemoved, 
  value = null, // Current uploaded file info: { documentId, originalName, url }
  linkedTo = "Profile",
  accept = ".pdf,.doc,.docx,.jpg,.jpeg,.png,.xlsx",
  // `compact`: a one-line drop row with a dashed accent border (the ASN
  // wizard's documents card). `error` outlines it in the danger colour.
  compact = false,
  error: invalid = false,
}) {
  const [isDragActive, setIsDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(0);
  const fileInputRef = useRef(null);

  const getHeaders = () => {
    const headers = {};
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem('jwt_token');
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }
    return headers;
  };

  const handleDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setIsDragActive(true);
    } else if (e.type === "dragleave") {
      setIsDragActive(false);
    }
  };

  const validateFile = (file) => {
    const allowedExtensions = accept.split(',');
    const fileExt = `.${file.name.split('.').pop().toLowerCase()}`;
    
    if (!allowedExtensions.includes(fileExt)) {
      return `File type not permitted. Allowed: ${accept}`;
    }

    // Limits check: Images 5MB, Docs 10MB
    const isImage = file.type.startsWith('image/');
    const limit = isImage ? 5 * 1024 * 1024 : 10 * 1024 * 1024;
    
    if (file.size > limit) {
      return `File too large. Max size: ${isImage ? '5MB (Image)' : '10MB (Document)'}`;
    }

    return null;
  };

  const uploadFile = async (file) => {
    const validationError = validateFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError(null);
    setUploading(true);
    setProgress(15);

    const formData = new FormData();
    formData.append('file', file);
    formData.append('linkedTo', linkedTo);

    try {
      const baseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
      setProgress(40);
      
      const response = await fetch(`${baseUrl}/uploads`, {
        method: 'POST',
        headers: getHeaders(),
        body: formData
      });

      setProgress(85);

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `Upload failed with status ${response.status}`);
      }

      const result = await response.json();
      setProgress(100);
      setUploading(false);

      if (onUploadComplete) {
        onUploadComplete({
          documentId: result.documentId,
          originalName: result.originalName,
          url: result.url
        });
      }
    } catch (err) {
      console.error('[Upload Error]', err);
      setError(err.message || 'Network upload failed');
      setUploading(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragActive(false);

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      uploadFile(e.dataTransfer.files[0]);
    }
  };

  const handleChange = (e) => {
    e.preventDefault();
    if (e.target.files && e.target.files[0]) {
      uploadFile(e.target.files[0]);
    }
  };

  const handleRemove = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!value || !value.documentId) return;

    if (confirm(`Remove file "${value.originalName}"?`)) {
      setUploading(true);
      try {
        const baseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
        const response = await fetch(`${baseUrl}/uploads/${value.documentId}`, {
          method: 'DELETE',
          headers: getHeaders()
        });

        if (!response.ok) {
          throw new Error('Failed to delete file from server');
        }

        setUploading(false);
        if (onFileRemoved) {
          onFileRemoved();
        }
      } catch (err) {
        console.error('[Delete Error]', err);
        setError(err.message || 'Failed to delete file');
        setUploading(false);
      }
    }
  };

  const formatSize = (bytes) => {
    if (!bytes) return '0 Bytes';
    const k = 1024;
    const dm = 1;
    const sizes = ['Bytes', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
  };

  if (compact) {
    return (
      <div className="w-full space-y-1.5">
        <span className="label flex items-center">{label}</span>
        {error && (
          <p role="alert" className="flex items-start gap-1.5 text-xs text-danger">
            <AlertCircle className="mt-px size-3.5 shrink-0" aria-hidden="true" />
            <span className="flex-1">{error}</span>
            <button type="button" onClick={() => setError(null)} className="cursor-pointer hover:underline">Dismiss</button>
          </p>
        )}
        {value ? (
          <div className="flex min-h-12 items-center gap-3 rounded-xl border border-border bg-accent-tint px-3.5 py-2">
            <File className="size-5 shrink-0 text-accent-text" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-fg">{value.originalName}</p>
              <p className="text-xs text-fg-muted">Uploaded{value.size ? ` · ${formatSize(value.size)}` : ''}</p>
            </div>
            <button
              type="button"
              onClick={handleRemove}
              disabled={uploading}
              aria-label={`Remove ${value.originalName}`}
              className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-fg-muted hover:bg-surface hover:text-danger disabled:opacity-50"
            >
              {uploading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Trash2 className="size-4" aria-hidden="true" />}
            </button>
          </div>
        ) : (
          <div
            role="button"
            tabIndex={uploading ? -1 : 0}
            onDragEnter={handleDrag}
            onDragOver={handleDrag}
            onDragLeave={handleDrag}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputRef.current?.click(); } }}
            className={`flex min-h-12 cursor-pointer items-center justify-center gap-2.5 rounded-xl border-[1.5px] border-dashed px-3 py-2 text-sm font-medium text-fg transition-colors select-none hover:bg-accent-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-solid)] ${
              invalid ? 'border-danger' : 'border-accent-solid'} ${isDragActive ? 'bg-accent-tint' : ''} ${uploading ? 'pointer-events-none opacity-80' : ''}`}
          >
            <input
              type="file"
              id={id}
              ref={fileInputRef}
              onChange={handleChange}
              accept={accept}
              className="hidden"
              disabled={uploading}
            />
            {uploading ? (
              <><Loader2 className="size-5 animate-spin text-accent-text" aria-hidden="true" />Uploading… {progress}%</>
            ) : (
              <><UploadCloud className="size-5 shrink-0 text-accent-text" aria-hidden="true" />{isDragActive ? 'Drop here to attach' : 'Drag a file here or click to browse'}</>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-1.5 w-full">
      <span className="label">{label}</span>

      {/* ERROR MESSAGE CARD */}
      {error && (
        <div className="bg-rose-900/20 border border-rose-900/50 p-2 rounded-none text-rose-400 flex items-start gap-2 animate-fade-in">
          <AlertCircle className="size-3.5 text-rose-400 shrink-0 mt-0.5" />
          <span className="text-[10px] font-semibold leading-normal pr-4">{error}</span>
          <button onClick={() => setError(null)} className="ml-auto text-[10px] hover:underline cursor-pointer select-none">Dismiss</button>
        </div>
      )}

      {value ? (
        /* UPLOADED FILE PREVIEW CARD */
        <div className="card p-2.5 flex items-center justify-between animate-fade-in">
          <div className="flex items-center gap-2.5 min-w-0 pr-4">
            <div className="size-7 rounded-none bg-surface2 border border-border flex items-center justify-center text-text-tertiary shrink-0">
              <File className="size-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-text-primary truncate leading-tight">{value.originalName}</p>
              <p className="text-[9px] text-text-tertiary font-mono mt-0.5">Uploaded &bull; {value.size ? formatSize(value.size) : 'Link Attached'}</p>
            </div>
          </div>

          <button
            onClick={handleRemove}
            disabled={uploading}
            className="p-1.5 text-text-tertiary hover:text-rose-400 hover:bg-surface2 transition-colors duration-150 rounded-none cursor-pointer shrink-0 disabled:opacity-50"
            title="Remove File"
          >
            {uploading ? <Loader2 className="size-4 animate-spin text-text-tertiary" /> : <Trash2 className="size-4" />}
          </button>
        </div>
      ) : (
        /* DROP ZONE */
        <div
          onDragEnter={handleDrag}
          onDragOver={handleDrag}
          onDragLeave={handleDrag}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`border border-dashed rounded-none p-5 flex flex-col items-center justify-center text-center cursor-pointer transition-colors duration-150 min-h-[100px] bg-base hover:bg-surface2 border-border-em select-none ${
            isDragActive ? 'border-[var(--accent-solid)] bg-surface2' : ''
          } ${uploading ? 'pointer-events-none opacity-80' : ''}`}
        >
          <input
            type="file"
            id={id}
            ref={fileInputRef}
            onChange={handleChange}
            accept={accept}
            className="hidden"
            disabled={uploading}
          />

          {uploading ? (
            <div className="space-y-2 flex flex-col items-center">
              <Loader2 className="size-6 animate-spin" style={{ color: 'var(--accent-solid)' }} />
              <div className="space-y-0.5">
                <p className="text-xs font-bold text-text-secondary">Uploading attachment...</p>
                <div className="w-24 bg-surface2 h-1 rounded-none overflow-hidden border border-border">
                  <div className="h-full transition-all duration-300" style={{ width: `${progress}%`, backgroundColor: 'var(--accent-solid)' }}></div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5 flex flex-col items-center">
              <UploadCloud className={`size-6 transition-colors duration-150 ${isDragActive ? 'text-text-primary' : 'text-text-tertiary'}`} />
              <div className="space-y-0.5">
                <p className="text-xs font-bold text-text-secondary">
                  {isDragActive ? "Drop here to attach" : "Drag files here or click to browse"}
                </p>
                <p className="text-[9px] text-text-tertiary font-mono">
                  Supports PDF, DOC, DOCX, XLS, JPG, PNG (Max {accept.includes('png') ? '5MB images' : '10MB documents'})
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
