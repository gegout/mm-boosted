// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react';

/**
 * The mm-boosted mark: an open ring on a dark tile, a nod to the messenger it builds on, with a
 * bolt through it. Same drawing as assets/boosted/logo.svg.
 */
export default function BoostedLogo({size = 24}: {size?: number}) {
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
            <rect
                x='16'
                y='16'
                width='480'
                height='480'
                rx='108'
                fill='#1B1E25'
            />
            <path
                d='M331 131a146 146 0 1 1-150 0'
                fill='none'
                stroke='#FFFFFF'
                strokeWidth='54'
                strokeLinecap='round'
            />
            <path
                d='M296 96 176 276h76l-30 140 138-196h-80z'
                fill='url(#boosted-logo-bolt)'
                stroke='#14161B'
                strokeWidth='14'
                strokeLinejoin='round'
            />
        </svg>
    );
}
