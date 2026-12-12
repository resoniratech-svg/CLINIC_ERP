import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FileText,
  Upload,
  Search,
  Eye,
  Download,
  Trash2,
  Loader2,
  FileImage,
  FileSpreadsheet,
  File,
  CalendarClock,
  ShieldCheck,
  UserCheck,
  Plus,
} from 'lucide-react';
import { documentsApi } from '../../api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { Modal } from '../../components/common/Modal';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { EmptyState } from '../../components/common/EmptyState';

const PRESET_CATEGORIES = [
  'Certificate',
  'License',
  'ID Proof',
  'Clinic Document',
  'Report',
  'Other',
];

const ACCEPTED_TYPES = '.pdf,.jpg,.jpeg,.png,.webp,.gif,.bmp,.doc,.docx,.xls,.xlsx,.csv,.txt,.ppt,.pptx';
const MAX_FILE_BYTES = 15 * 1024 * 1024;

function formatFileSize(bytes = 0) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatExactDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

function getFileIcon(mime = '', fileName = '') {
  const lower = `${mime} ${fileName}`.toLowerCase();
  if (lower.includes('image') || /\.(jpg|jpeg|png|webp|gif|bmp)$/.test(lower)) {
    return <FileImage className="w-4 h-4 text-emerald-600 shrink-0" />;
  }
  if (lower.includes('pdf') || lower.endsWith('.pdf')) {
    return <FileText className="w-4 h-4 text-red-600 shrink-0" />;
  }
  if (lower.includes('sheet') || lower.includes('excel') || /\.(xls|xlsx|csv)$/.test(lower)) {
    return <FileSpreadsheet className="w-4 h-4 text-green-700 shrink-0" />;
  }
  return <File className="w-4 h-4 text-blue-600 shrink-0" />;
}

function isPreviewable(mime = '', fileName = '') {
  const lower = `${mime} ${fileName}`.toLowerCase();
  return (
    lower.startsWith('image/') ||
    lower.includes('pdf') ||
    /\.(pdf|jpg|jpeg|png|webp|gif|bmp)$/.test(lower)
  );
}

export const DocumentsPage = () => {
  const { user } = useAuth();
  const { showToast } = useToast();

  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [senderFilter, setSenderFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [availableCategories, setAvailableCategories] = useState([]);

  // Upload modal state
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [title, setTitle] = useState('');
  const [categorySelect, setCategorySelect] = useState('');
  const [customCategory, setCustomCategory] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);

  // Preview modal state
  const [previewDoc, setPreviewDoc] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);

  // Delete modal state
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const fetchCategories = useCallback(async () => {
    try {
      const res = await documentsApi.getCategories();
      if (res?.success && Array.isArray(res.data)) {
        setAvailableCategories(res.data);
        setCategoryFilter((prev) => {
          if (!prev) return '';
          const stillExists =
            PRESET_CATEGORIES.some((p) => p.toLowerCase() === prev.toLowerCase()) ||
            res.data.some((c) => c.toLowerCase() === prev.toLowerCase());
          return stillExists ? prev : '';
        });
      }
    } catch (err) {
      // Non-blocking
    }
  }, []);

  const fetchDocuments = useCallback(async () => {
    setLoading(true);
    try {
      const params = {};
      if (searchTerm.trim()) params.search = searchTerm.trim();
      if (senderFilter) params.sender_role = senderFilter;
      if (categoryFilter) params.category = categoryFilter;
      const res = await documentsApi.getDocuments(params);
      if (res?.success && Array.isArray(res.data)) {
        setDocuments(res.data);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load documents', 'error');
    } finally {
      setLoading(false);
    }
  }, [searchTerm, senderFilter, categoryFilter, showToast]);

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchDocuments();
    }, 250);
    return () => clearTimeout(timer);
  }, [fetchDocuments]);

  const filterCategoryOptions = useMemo(() => {
    const seen = new Set(PRESET_CATEGORIES.map((c) => c.toLowerCase()));
    const customOnes = [];
    for (const cat of availableCategories) {
      const trimmed = String(cat || '').trim();
      if (trimmed && !seen.has(trimmed.toLowerCase())) {
        seen.add(trimmed.toLowerCase());
        customOnes.push(trimmed);
      }
    }
    return [...PRESET_CATEGORIES, ...customOnes];
  }, [availableCategories]);

  // Clean up object URL on preview close or unmount
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const resetUploadForm = () => {
    setTitle('');
    setCategorySelect('');
    setCustomCategory('');
    setNotes('');
    setSelectedFile(null);
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      showToast('File size exceeds 15 MB limit', 'warning');
      e.target.value = '';
      return;
    }
    setSelectedFile(file);
  };

  const handleUploadSubmit = async (e) => {
    e.preventDefault();
    if (!title.trim()) {
      showToast('Document title is required', 'warning');
      return;
    }
    if (!selectedFile) {
      showToast('Please select a file to upload', 'warning');
      return;
    }

    const finalCategory =
      categorySelect === 'Custom' ? customCategory.trim() : categorySelect.trim();

    if (categorySelect === 'Custom' && !finalCategory) {
      showToast('Please enter a custom category or choose another option', 'warning');
      return;
    }

    const formData = new FormData();
    formData.append('title', title.trim());
    if (finalCategory) formData.append('category', finalCategory);
    if (notes.trim()) formData.append('notes', notes.trim());
    formData.append('file', selectedFile);

    setUploading(true);
    try {
      const res = await documentsApi.uploadDocument(formData);
      if (res?.success) {
        showToast('Document uploaded successfully', 'success');
        resetUploadForm();
        setIsUploadOpen(false);
        fetchCategories();
        fetchDocuments();
      } else {
        showToast(res?.message || 'Failed to upload document', 'error');
      }
    } catch (err) {
      showToast(err.message || 'Failed to upload document', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handlePreview = async (doc) => {
    setPreviewDoc(doc);
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
    }
    if (!isPreviewable(doc.mime_type, doc.file_name)) {
      return;
    }
    setPreviewLoading(true);
    try {
      const blob = await documentsApi.fetchDocumentBlob(doc.document_id, 'preview');
      const typedBlob = new Blob([blob], { type: doc.mime_type || blob.type || 'application/octet-stream' });
      const url = URL.createObjectURL(typedBlob);
      setPreviewUrl(url);
    } catch (err) {
      showToast(err.message || 'Failed to preview document', 'error');
      setPreviewDoc(null);
    } finally {
      setPreviewLoading(false);
    }
  };

  const closePreview = () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
    }
    setPreviewDoc(null);
  };

  const handleDownload = async (doc) => {
    try {
      const blob = await documentsApi.fetchDocumentBlob(doc.document_id, 'download');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = doc.file_name || `document-${doc.document_id}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      showToast(err.message || 'Failed to download document', 'error');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await documentsApi.deleteDocument(deleteTarget.document_id);
      if (res?.success) {
        showToast('Document deleted successfully', 'success');
        setDeleteTarget(null);
        fetchCategories();
        fetchDocuments();
      } else {
        showToast(res?.message || 'Failed to delete document', 'error');
      }
    } catch (err) {
      showToast(err.message || 'Failed to delete document', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const isSuperAdmin = user?.role === 'super_admin';

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-700 shrink-0">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-extrabold text-slate-900 tracking-tight">
              Documents & Certificates
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              {isSuperAdmin
                ? 'Upload clinic documents or review certificates, PDFs, and files sent by PRO.'
                : 'Upload certificates, PDFs, or images to share directly with Super Admin, and view documents sent to PRO.'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            resetUploadForm();
            setIsUploadOpen(true);
          }}
          className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-md shadow-blue-500/20 flex items-center gap-2 transition-all cursor-pointer self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>Upload Document</span>
        </button>
      </div>

      {/* Filters Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search by title, category, notes, file name, or sender..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white font-semibold text-slate-700 focus:ring-2 focus:ring-blue-500 focus:outline-none cursor-pointer min-w-[170px]"
          >
            <option value="">All Categories</option>
            {filterCategoryOptions.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {[
            { id: '', label: 'All Documents' },
            { id: 'pro_manager', label: 'Sent by PRO' },
            { id: 'super_admin', label: 'Sent by Super Admin' },
          ].map((tab) => (
            <button
              key={tab.id || 'all'}
              type="button"
              onClick={() => setSenderFilter(tab.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                senderFilter === tab.id
                  ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Documents List */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-2xs overflow-hidden">
        {loading ? (
          <div className="p-12">
            <LoadingSpinner label="Loading documents..." />
          </div>
        ) : documents.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={FileText}
              title="No documents found"
              description="Upload a certificate, PDF, image, or document to share between Super Admin and PRO."
              action={
                <button
                  type="button"
                  onClick={() => {
                    resetUploadForm();
                    setIsUploadOpen(true);
                  }}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                >
                  Upload First Document
                </button>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <th className="py-3.5 px-4">Document Title & Notes</th>
                  <th className="py-3.5 px-4">Category</th>
                  <th className="py-3.5 px-4">File</th>
                  <th className="py-3.5 px-4">Sent By</th>
                  <th className="py-3.5 px-4">Sent Date & Time</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {documents.map((doc) => {
                  const isFromSA = doc.uploaded_by_role === 'super_admin';
                  return (
                    <tr key={doc.document_id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3.5 px-4 max-w-xs">
                        <div className="font-bold text-slate-900">{doc.title}</div>
                        {doc.notes && (
                          <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2 whitespace-pre-line">
                            {doc.notes}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {doc.category ? (
                          <span className="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                            {doc.category}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          {getFileIcon(doc.mime_type, doc.file_name)}
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-800 truncate max-w-[180px]" title={doc.file_name}>
                              {doc.file_name}
                            </div>
                            <div className="text-[10px] text-slate-400 font-mono">
                              {formatFileSize(doc.file_size)}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-slate-800">
                          {doc.uploaded_by_name || doc.uploaded_by_username || 'User'}
                        </div>
                        <span
                          className={`mt-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            isFromSA
                              ? 'bg-blue-50 text-blue-700 border-blue-200'
                              : 'bg-purple-50 text-purple-700 border-purple-200'
                          }`}
                        >
                          {isFromSA ? <ShieldCheck className="w-3 h-3" /> : <UserCheck className="w-3 h-3" />}
                          {isFromSA ? 'Super Admin' : 'PRO'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 text-slate-700 font-medium">
                          <CalendarClock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{formatExactDateTime(doc.created_at)}</span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handlePreview(doc)}
                            title="Preview"
                            className="p-1.5 rounded-lg text-slate-600 hover:text-blue-700 hover:bg-blue-50 border border-transparent hover:border-blue-200 transition-colors cursor-pointer"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownload(doc)}
                            title="Download"
                            className="p-1.5 rounded-lg text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 border border-transparent hover:border-emerald-200 transition-colors cursor-pointer"
                          >
                            <Download className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(doc)}
                            title="Delete"
                            className="p-1.5 rounded-lg text-slate-600 hover:text-red-700 hover:bg-red-50 border border-transparent hover:border-red-200 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Upload Modal */}
      <Modal
        isOpen={isUploadOpen}
        onClose={() => !uploading && setIsUploadOpen(false)}
        title="Upload Document / Certificate"
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleUploadSubmit} className="space-y-4 text-xs">
          <div>
            <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
              Title *
            </label>
            <input
              type="text"
              required
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Clinic Registration Certificate 2026"
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
              Category
            </label>
            <select
              value={categorySelect}
              onChange={(e) => {
                setCategorySelect(e.target.value);
                if (e.target.value !== 'Custom') setCustomCategory('');
              }}
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
            >
              <option value="">Select category</option>
              {PRESET_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
              <option value="Custom">Custom</option>
            </select>
            {categorySelect === 'Custom' && (
              <input
                type="text"
                maxLength={100}
                value={customCategory}
                onChange={(e) => setCustomCategory(e.target.value)}
                placeholder="Enter custom category"
                className="mt-2 w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
              />
            )}
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
              Notes
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add any details or remarks about this document..."
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none resize-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
              File (PDF, JPG, PNG, DOC, XLS, etc.) *
            </label>
            <label className="flex flex-col items-center justify-center p-5 border-2 border-dashed border-slate-300 hover:border-blue-400 rounded-2xl bg-slate-50/70 cursor-pointer transition-colors">
              <Upload className="w-6 h-6 text-blue-600 mb-1.5" />
              <span className="font-semibold text-slate-700 text-center">
                {selectedFile ? selectedFile.name : 'Click to choose a certificate, PDF, image, or document'}
              </span>
              <span className="text-[11px] text-slate-400 mt-0.5">
                {selectedFile ? formatFileSize(selectedFile.size) : 'Maximum size: 15 MB'}
              </span>
              <input
                type="file"
                accept={ACCEPTED_TYPES}
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
          </div>

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsUploadOpen(false)}
              disabled={uploading}
              className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 font-semibold text-xs cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={uploading}
              className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md shadow-blue-500/20 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {uploading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Uploading...</span>
                </>
              ) : (
                <>
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload & Share</span>
                </>
              )}
            </button>
          </div>
        </form>
      </Modal>

      {/* Preview Modal */}
      <Modal
        isOpen={Boolean(previewDoc)}
        onClose={closePreview}
        title={previewDoc ? `Preview: ${previewDoc.title}` : 'Document Preview'}
        maxWidth="max-w-4xl"
      >
        {previewDoc && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-slate-50 rounded-2xl border border-slate-200">
              <div>
                <div className="font-bold text-slate-900">{previewDoc.file_name}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Sent by <span className="font-semibold text-slate-700">{previewDoc.uploaded_by_name || 'User'}</span> •{' '}
                  {formatExactDateTime(previewDoc.created_at)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleDownload(previewDoc)}
                className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </button>
            </div>

            {previewLoading ? (
              <div className="py-16">
                <LoadingSpinner label="Loading preview..." />
              </div>
            ) : !isPreviewable(previewDoc.mime_type, previewDoc.file_name) ? (
              <div className="p-10 text-center bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                <p className="font-semibold text-slate-700">
                  Browser preview is not available for this file type ({previewDoc.file_name}).
                </p>
                <p className="text-slate-500">Click Download above to open it on your device.</p>
              </div>
            ) : previewUrl ? (
              (previewDoc.mime_type || '').startsWith('image/') ||
              /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(previewDoc.file_name || '') ? (
                <div className="bg-slate-100 rounded-2xl p-3 flex items-center justify-center max-h-[65vh] overflow-auto">
                  <img
                    src={previewUrl}
                    alt={previewDoc.title}
                    className="max-h-[60vh] w-auto object-contain rounded-xl shadow-xs"
                  />
                </div>
              ) : (
                <iframe
                  src={previewUrl}
                  title={previewDoc.title}
                  className="w-full h-[65vh] rounded-2xl border border-slate-200 bg-white"
                />
              )
            ) : null}
          </div>
        )}
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !deleting && setDeleteTarget(null)}
        title="Delete Document"
        maxWidth="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4 text-xs">
            <p className="text-slate-600 leading-relaxed">
              Are you sure you want to delete <span className="font-bold text-slate-900">{deleteTarget.title}</span> (
              <span className="font-mono">{deleteTarget.file_name}</span>)? It will be removed from both the Super Admin and PRO portals.
            </p>
            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 font-semibold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleting}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>Delete Document</span>
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
