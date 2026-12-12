import React, { useEffect, useRef, useState } from 'react';
import { Camera, Upload, Trash2, User, X, Check } from 'lucide-react';

function resizeImageToDataUrl(source, maxDim = 400, quality = 0.85) {
  const width = source.videoWidth || source.naturalWidth || source.width || maxDim;
  const height = source.videoHeight || source.naturalHeight || source.height || maxDim;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(source, 0, 0, targetW, targetH);
  return canvas.toDataURL('image/jpeg', quality);
}

export const StaffPhotoField = ({ value, onChange, name = '' }) => {
  const fileInputRef = useRef(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  useEffect(() => {
    if (cameraOpen && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [cameraOpen]);

  const handleFileChange = (e) => {
    setCameraError('');
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setCameraError('Please select a valid image file (JPG, PNG, WEBP).');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const dataUrl = resizeImageToDataUrl(img);
        onChange(dataUrl);
      };
      img.onerror = () => setCameraError('Could not read the selected image.');
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleOpenCamera = async () => {
    setCameraError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera is not supported in this browser. Please upload a photo instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
    } catch {
      setCameraError('Unable to access camera. Check browser permissions or upload a photo.');
    }
  };

  const handleCapture = () => {
    if (!videoRef.current) return;
    const dataUrl = resizeImageToDataUrl(videoRef.current);
    onChange(dataUrl);
    stopCamera();
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {value ? (
            <img
              src={value}
              alt={name || 'Staff photo'}
              className="w-14 h-14 rounded-xl object-cover border border-slate-200 shadow-xs shrink-0"
            />
          ) : (
            <div className="w-14 h-14 rounded-xl bg-slate-100 border border-dashed border-slate-300 flex items-center justify-center text-slate-400 shrink-0">
              <User className="w-6 h-6" />
            </div>
          )}
          <div>
            <div className="text-[11px] font-bold text-slate-700">Staff Photo</div>
            <div className="text-[10px] text-slate-400">
              Take a live photo with camera or upload JPG/PNG
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold transition-colors cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Upload</span>
          </button>

          <button
            type="button"
            onClick={cameraOpen ? stopCamera : handleOpenCamera}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-700 text-[11px] font-bold transition-colors cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>{cameraOpen ? 'Close Camera' : 'Take Photo'}</span>
          </button>

          {value && (
            <button
              type="button"
              onClick={() => onChange('')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-600 text-[11px] font-bold transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Remove</span>
            </button>
          )}
        </div>
      </div>

      {cameraOpen && (
        <div className="rounded-xl border border-blue-200 bg-slate-900 p-3 space-y-2.5">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="w-full max-h-56 rounded-lg object-cover bg-black mx-auto"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={stopCamera}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
            <button
              type="button"
              onClick={handleCapture}
              className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Capture Photo</span>
            </button>
          </div>
        </div>
      )}

      {cameraError && (
        <div className="text-[11px] text-red-600 font-medium">{cameraError}</div>
      )}
    </div>
  );
};
