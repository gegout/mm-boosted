// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react';

/** The mm-boosted mark: a conversation with a charge through it. Same drawing as assets/boosted/logo.svg. */
export default function BoostedLogo({size = 24}: {size?: number}) {
    const outline = 'M256 44c-121 0-212 82-212 190 0 60 29 113 76 148l-22 86 104-52c17 4 35 6 54 6 121 0 212-82 212-188S377 44 256 44z';
    return (
        <svg
            className='boosted-logo'
            viewBox='0 0 512 512'
            width={size}
            height={size}
            role='img'
            aria-label='mm-boosted'
        >
            <defs>
                <linearGradient
                    id='boosted-logo-bolt'
                    x1='0'
                    y1='0'
                    x2='0'
                    y2='1'
                >
                    <stop
                        offset='0'
                        stopColor='#FFB300'
                    />
                    <stop
                        offset='0.55'
                        stopColor='#FF6A00'
                    />
                    <stop
                        offset='1'
                        stopColor='#FF3D00'
                    />
                </linearGradient>
            </defs>
            <path
                d={outline}
                fill='#1B1E25'
                stroke='#FF6A00'
                strokeWidth='18'
                strokeLinejoin='round'
            />
            <path
                d='M298 92 150 262h88l-34 158 162-190h-92z'
                fill='url(#boosted-logo-bolt)'
                stroke='#FFF3E0'
                strokeWidth='8'
                strokeLinejoin='round'
            />
        </svg>
    );
}
