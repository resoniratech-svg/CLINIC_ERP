import React, { useState } from 'react';

export const StaffAvatar = ({ photoUrl, name, fallback = 'U', className = 'w-16 h-16 text-xl bg-blue-600 text-white' }) => {
  const [imgError, setImgError] = useState(false);

  if (photoUrl && !imgError) {
    return (
      <img
        src={photoUrl}
        alt={name || 'Staff Photo'}
        onError={() => setImgError(true)}
        className={`${className} rounded-full object-cover border border-slate-200 shadow-sm`}
      />
    );
  }

  return (
    <div className={`${className} rounded-full font-bold flex items-center justify-center`}>
      {name?.charAt(0)?.toUpperCase() || fallback}
    </div>
  );
};
