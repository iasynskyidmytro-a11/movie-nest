import { useId } from "react";
import { Globe, Monitor } from "lucide-react";

/**
 * The small logos next to the operating system and the browser of a session
 * in "Active sessions" (components/active-sessions.tsx).
 *
 * Decoration only, hidden from screen readers: the logo is chosen from the
 * two words the session list already shows, and the name next to it is what
 * is read.
 *
 * Logos exist for Windows, macOS, iOS, Linux, Android and for Chrome,
 * Firefox, Safari, Edge, in their published colours; Apple's logo has none of
 * its own and uses the text colour. Every other value (ChromeOS, Opera,
 * Samsung Internet, "Unknown", anything unexpected) gets a neutral icon from
 * the app's icon set.
 *
 * Nothing is fetched at run time and no dependency is needed: the drawings
 * were converted from SVG to JSX element for element, with no path, colour
 * or gradient changed. Sources:
 *
 *  - Windows, Android, Linux, Chrome, Firefox, Edge: "SVG Logos" by Gil
 *    Barbara (https://github.com/gilbarbara/logos), CC0 1.0, as packaged in
 *    @iconify-json/logos 1.2.21.
 *  - Safari: "devicon" (https://github.com/devicons/devicon), MIT License,
 *    Copyright (c) 2015 konpa, as packaged in @iconify-json/devicon
 *    1.2.85. (The Safari drawing of the first set is eleven times
 *    larger.) The MIT permission notice: Permission is hereby granted, free
 *    of charge, to any person obtaining a copy of this software and
 *    associated documentation files (the "Software"), to deal in the
 *    Software without restriction, including without limitation the rights
 *    to use, copy, modify, merge, publish, distribute, sublicense, and/or
 *    sell copies of the Software, and to permit persons to whom the Software
 *    is furnished to do so, subject to the following conditions: The above
 *    copyright notice and this permission notice shall be included in all
 *    copies or substantial portions of the Software. THE SOFTWARE IS
 *    PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
 *  - Apple (macOS and iOS): Simple Icons 12.4.0 (https://simpleicons.org),
 *    CC0 1.0.
 *
 * Those licences cover the drawings as files. The logos themselves are
 * trademarks of their owners and are used here for one purpose only: to say
 * which product a session was opened in.
 *
 *  - The Android robot is reproduced or modified from work created and
 *    shared by Google and used according to terms described in the Creative
 *    Commons 3.0 Attribution License.
 *  - Tux, the Linux penguin, was created by Larry Ewing (lewing@isc.tamu.edu)
 *    with The GIMP.
 */

// The app's small icon size (h-4 w-4). A logo that is not square keeps its
// proportions inside that box.
const ICON_CLASS = "h-4 w-4 shrink-0";
// The neutral icons are a little quieter than the name they stand next to.
const NEUTRAL_CLASS = `${ICON_CLASS} text-zinc-500 dark:text-zinc-400`;

type LogoProps = { label: string };

/**
 * Gradients and filters are found by id. Every drawn logo gets ids of its
 * own, so that two rows with the same logo never share - or lose - one.
 */
const useLogoId = () => `device-logo-${useId().replace(/[^a-zA-Z0-9]/g, "")}-`;

// SVG Logos "microsoft-windows-icon"
function WindowsLogo({ label }: LogoProps) {
    return (
        <svg viewBox="0 0 256 256" aria-hidden="true" focusable="false" className={ICON_CLASS} data-device-icon={label}>
            <path fill="#0078d4" d="M0 0h121.329v121.329H0zm134.671 0H256v121.329H134.671zM0 134.671h121.329V256H0zm134.671 0H256V256H134.671z" />
        </svg>
    );
}

// SVG Logos "android-icon"
function AndroidLogo({ label }: LogoProps) {
    return (
        <svg viewBox="0 0 256 150" aria-hidden="true" focusable="false" className={ICON_CLASS} data-device-icon={label}>
            <path fill="#34a853" d="M255.285 143.47c-.084-.524-.164-1.042-.251-1.56a128.1 128.1 0 0 0-12.794-38.288a128.8 128.8 0 0 0-23.45-31.86a129.2 129.2 0 0 0-22.713-18.005c.049-.08.09-.168.14-.25c2.582-4.461 5.172-8.917 7.755-13.38l7.576-13.068c1.818-3.126 3.632-6.26 5.438-9.386q.643-1.115 1.023-2.297a11.78 11.78 0 0 0-.36-8.188q-.32-.76-.743-1.472a11.7 11.7 0 0 0-4.08-4.064a11.85 11.85 0 0 0-5.005-1.61a12 12 0 0 0-2.218.02q-.912.094-1.814.33a11.74 11.74 0 0 0-7.154 5.467c-1.814 3.127-3.628 6.26-5.438 9.386l-7.576 13.069c-2.583 4.462-5.173 8.918-7.755 13.38c-.282.487-.567.973-.848 1.467q-.586-.237-1.172-.462c-14.24-5.43-29.688-8.4-45.836-8.4c-.442 0-.879 0-1.324.006c-14.357.143-28.152 2.64-41.022 7.12a119 119 0 0 0-4.42 1.642c-.262-.455-.532-.911-.79-1.367c-2.583-4.462-5.173-8.918-7.755-13.38l-7.576-13.07a3915 3915 0 0 1-5.439-9.386A11.74 11.74 0 0 0 48.5.048a11.7 11.7 0 0 0-5.01 1.612a11.7 11.7 0 0 0-4.077 4.063c-.281.474-.532.967-.742 1.473a11.8 11.8 0 0 0-.365 8.188c.259.786.594 1.554 1.023 2.296a3973 3973 0 0 1 5.439 9.386q3.793 6.535 7.58 13.069c2.582 4.462 5.168 8.918 7.75 13.38c.02.038.046.075.065.112A129 129 0 0 0 45.32 64.38a129.7 129.7 0 0 0-22.2 24.015a128 128 0 0 0-9.34 15.24a128.2 128.2 0 0 0-10.843 28.764a131 131 0 0 0-1.951 9.524c-.087.518-.167 1.042-.247 1.56A125 125 0 0 0 0 149.118h256q-.307-2.837-.734-5.636z" />
            <path fill="#202124" d="M194.59 113.712c5.122-3.41 5.867-11.3 1.661-17.62c-4.203-6.323-11.763-8.682-16.883-5.273c-5.122 3.41-5.868 11.3-1.662 17.621c4.203 6.322 11.764 8.682 16.883 5.272m-116.071-5.25c4.206-6.321 3.46-14.21-1.662-17.62c-5.123-3.41-12.68-1.05-16.886 5.27c-4.203 6.323-3.458 14.212 1.662 17.622c5.122 3.41 12.683 1.05 16.886-5.272" />
        </svg>
    );
}

// SVG Logos "linux-tux"
function LinuxLogo({ label }: LogoProps) {
    const id = useLogoId();
    return (
        <svg viewBox="0 0 256 295" aria-hidden="true" focusable="false" className={ICON_CLASS} data-device-icon={label}>
            <defs>
                <linearGradient id={`${id}0`} x1="48.548%" x2="51.047%" y1="115.276%" y2="41.364%">
                    <stop offset="0%" stopColor="#ffeed7" />
                    <stop offset="100%" stopColor="#bdbfc2" />
                </linearGradient>
                <linearGradient id={`${id}1`} x1="54.407%" x2="46.175%" y1="2.404%" y2="90.542%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".8" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}2`} x1="51.86%" x2="47.947%" y1="88.248%" y2="9.748%">
                    <stop offset="0%" stopColor="#ffeed7" />
                    <stop offset="100%" stopColor="#bdbfc2" />
                </linearGradient>
                <linearGradient id={`${id}3`} x1="49.925%" x2="49.924%" y1="85.49%" y2="13.811%">
                    <stop offset="0%" stopColor="#ffeed7" />
                    <stop offset="100%" stopColor="#bdbfc2" />
                </linearGradient>
                <linearGradient id={`${id}4`} x1="53.901%" x2="45.956%" y1="3.102%" y2="93.895%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".65" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}5`} x1="45.593%" x2="54.811%" y1="5.475%" y2="93.524%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".65" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}6`} x1="49.984%" x2="49.984%" y1="89.845%" y2="40.632%">
                    <stop offset="0%" stopColor="#ffeed7" />
                    <stop offset="100%" stopColor="#bdbfc2" />
                </linearGradient>
                <linearGradient id={`${id}7`} x1="53.505%" x2="42.746%" y1="99.975%" y2="23.545%">
                    <stop offset="0%" stopColor="#ffeed7" />
                    <stop offset="100%" stopColor="#bdbfc2" />
                </linearGradient>
                <linearGradient id={`${id}8`} x1="49.841%" x2="50.241%" y1="13.229%" y2="94.673%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".8" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}9`} x1="49.927%" x2="50.727%" y1="37.327%" y2="92.782%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".65" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}10`} x1="49.876%" x2="49.876%" y1="2.299%" y2="81.204%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".65" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}11`} x1="49.833%" x2="49.824%" y1="2.272%" y2="71.799%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".65" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}12`} x1="53.467%" x2="38.949%" y1="48.921%" y2="98.1%">
                    <stop offset="0%" stopColor="#ffa63f" />
                    <stop offset="100%" stopColor="#ff0" />
                </linearGradient>
                <linearGradient id={`${id}13`} x1="52.373%" x2="47.579%" y1="143.009%" y2="-64.622%">
                    <stop offset="0%" stopColor="#ffeed7" />
                    <stop offset="100%" stopColor="#bdbfc2" />
                </linearGradient>
                <linearGradient id={`${id}14`} x1="30.581%" x2="65.887%" y1="34.024%" y2="89.175%">
                    <stop offset="0%" stopColor="#ffa63f" />
                    <stop offset="100%" stopColor="#ff0" />
                </linearGradient>
                <linearGradient id={`${id}15`} x1="59.572%" x2="48.361%" y1="-17.216%" y2="66.118%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".65" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}16`} x1="47.769%" x2="51.373%" y1="1.565%" y2="104.313%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".65" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}17`} x1="43.55%" x2="57.114%" y1="4.533%" y2="92.827%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".65" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`${id}18`} x1="49.733%" x2="50.558%" y1="17.609%" y2="99.385%">
                    <stop offset="0%" stopColor="#ffa63f" />
                    <stop offset="100%" stopColor="#ff0" />
                </linearGradient>
                <linearGradient id={`${id}19`} x1="50.17%" x2="49.68%" y1="2.89%" y2="94.17%">
                    <stop offset="0%" stopColor="#fff" stopOpacity=".65" />
                    <stop offset="100%" stopColor="#fff" stopOpacity="0" />
                </linearGradient>
                <filter id={`${id}20`} width="200%" height="200%" x="-50%" y="-50%" filterUnits="objectBoundingBox">
                    <feOffset in="SourceAlpha" result="shadowOffsetOuter1" />
                    <feGaussianBlur in="shadowOffsetOuter1" result="shadowBlurOuter1" stdDeviation="6.5" />
                </filter>
            </defs>
            <g fill="none">
                <path fill="#000" fillOpacity=".2" d="M235.125 249.359c0 17.355-52.617 31.497-117.54 31.497S.044 266.806.044 249.359c0-17.356 52.618-31.498 117.54-31.498c64.924 0 117.45 14.142 117.541 31.498" filter={`url(#${id}20)`} transform="translate(10)" />
                <path fill="#000" d="M63.213 215.474c-11.387-16.346-13.591-69.606 12.947-102.39C89.292 97.383 92.69 86.455 93.7 71.67c.734-16.805-11.846-66.851 35.537-70.616c48.027-3.857 45.364 43.526 45.088 68.596c-.183 21.12 15.52 33.15 26.355 49.68c19.927 30.303 18.274 82.461-3.765 110.745c-27.916 35.354-51.791 20.018-67.678 21.304c-29.752 1.745-30.762 17.54-66.024-35.905" />
                <path fill={`url(#${id}0)`} d="M169.1 122.451c8.265 7.622 29.661 41.69-4.224 62.995c-11.937 7.438 10.653 35.721 21.488 22.039c19.193-24.61 6.98-63.913-4.591-77.963c-7.714-9.917-19.651-13.774-12.672-7.07" transform="translate(10)" />
                <path fill="#000" stroke="#000" strokeWidth=".977" d="M176.805 117.86c13.59 11.02 38.292 49.587 2.204 74.748c-11.846 7.806 10.468 32.508 23.049 19.927c43.618-43.894-1.102-94.308-16.53-111.664c-13.774-15.151-25.987 3.49-8.723 16.989Z" />
                <path fill={`url(#${id}1)`} d="M147.245 25.02c-.459 12.581-14.325 23.51-30.946 24.52S86.639 41 87.097 28.418c.46-12.581 14.326-23.509 30.947-24.519c16.62-.918 29.66 8.54 29.201 21.12" transform="translate(10)" />
                <path fill={`url(#${id}2)`} d="M107.483 54.957c.46 8.173-3.397 15.06-8.723 15.335s-10.01-6.06-10.47-14.232S91.688 41 97.014 40.725s10.01 6.06 10.468 14.233" transform="translate(10)" />
                <path fill={`url(#${id}3)`} d="M117.125 55.6c.184 9.458 6.337 16.988 13.683 16.805c7.346-.184 13.131-7.99 12.948-17.54c-.184-9.458-6.336-16.988-13.683-16.804c-7.346.183-13.223 8.08-12.948 17.539" transform="translate(10)" />
                <path fill="#000" d="M133.186 57.712c-.092 5.234 2.48 9.458 5.877 9.458c3.306 0 6.153-4.224 6.245-9.366c.091-5.234-2.48-9.459-5.878-9.459c-3.397 0-6.152 4.225-6.244 9.367m-21.212.092c.459 4.316-1.194 7.989-3.582 8.356c-2.387.276-4.683-2.938-5.142-7.254s1.194-7.99 3.581-8.357c2.388-.275 4.684 2.939 5.143 7.255" />
                <path fill={`url(#${id}4)`} d="M124.564 54.773c-.276 2.939 1.102 5.326 3.03 5.51s3.765-2.112 4.04-4.959c.276-2.938-1.102-5.326-3.03-5.51c-1.928-.183-3.765 2.113-4.04 4.96" transform="translate(10)" />
                <path fill={`url(#${id}5)`} d="M99.953 55.508c.276 2.388-.734 4.5-2.203 4.683c-1.47.184-2.847-1.653-3.123-4.132c-.275-2.388.735-4.5 2.204-4.683c1.47-.184 2.847 1.744 3.122 4.132" transform="translate(10)" />
                <path fill={`url(#${id}6)`} d="M71.027 145.684c6.52-14.785 20.386-40.772 20.662-60.883c0-15.978 47.843-19.835 51.7-3.856c3.856 15.978 13.59 39.853 19.834 51.424c6.245 11.478 24.335 48.118 5.051 80.074c-17.356 28.284-69.973 50.69-98.073-3.856c-9.55-18.917-7.806-42.333.826-62.903" transform="translate(10)" />
                <path fill={`url(#${id}7)`} d="M65.15 134.664c-5.601 10.56-17.172 38.293 11.112 53.445c30.395 16.162 30.303 49.312-6.245 33.517c-33.425-14.233-18.641-71.902-9.274-85.676c6.06-9.642 15.243-21.488 4.407-1.286" transform="translate(10)" />
                <path fill="#000" stroke="#000" strokeWidth="1.25" d="M79.925 122.727c-8.907 14.509-30.211 48.669-1.652 66.484c38.384 23.6 27.548 47.108-7.53 25.895c-49.404-29.568-5.97-89.257 13.774-112.03c22.59-25.529 4.316 4.683-4.592 19.65Z" />
                <path fill={`url(#${id}8)`} d="M156.428 151.285c0 16.162-15.519 37.1-42.15 36.916c-27.456.183-39.118-20.754-39.118-36.916s18.182-29.293 40.588-29.293c22.498.092 40.68 13.132 40.68 29.293" transform="translate(10)" />
                <path fill={`url(#${id}9)`} d="M141.92 100.504c-.276 16.713-11.204 20.662-24.978 20.662s-23.784-2.48-24.978-20.662c0-11.387 11.203-17.998 24.978-17.998c13.774-.092 24.977 6.52 24.977 17.998" transform="translate(10)" />
                <path fill={`url(#${id}10)`} d="M58.63 126.216c9-13.682 28.008-34.711 3.582 2.939c-19.835 31.038-7.346 50.965-.918 56.474c18.549 16.53 17.814 27.64 3.214 18.917c-31.314-18.641-24.794-50.047-5.878-78.33" transform="translate(10)" />
                <path fill={`url(#${id}11)`} d="M188.936 131.818c-7.806-16.07-32.6-56.842 1.193-9.459c30.763 42.884 9.183 72.729 5.326 75.667c-3.856 2.939-16.804 8.908-13.04-1.469c3.858-10.377 22.958-30.028 6.52-64.74" transform="translate(10)" />
                <path fill={`url(#${id}12)`} stroke="#e68c3f" strokeWidth="6.25" d="M51.835 258.542c-20.57-10.928-50.414 2.112-39.578-27.457c2.204-6.704-3.214-16.805.275-23.325c4.133-7.989 13.04-6.244 18.366-11.57c5.234-5.51 8.54-15.06 18.366-13.59c9.734 1.468 16.254 13.406 23.049 28.099c5.05 10.468 22.865 25.253 21.672 37.007c-1.47 17.998-21.948 21.396-42.15 10.836Z" transform="translate(10)" />
                <path fill={`url(#${id}13)`} d="M201.608 189.119c-3.122 5.877-16.162 15.335-24.886 12.856c-8.815-2.388-12.856-15.795-11.111-25.988c1.653-11.386 11.111-12.03 23.05-6.336c12.855 6.336 16.712 11.662 12.947 19.468" transform="translate(10)" />
                <path fill={`url(#${id}14)`} stroke="#e68c3f" strokeWidth="6.251" d="M194.445 253.49c15.06-18.273 48.578-14.508 25.988-39.577c-4.775-5.418-3.306-16.989-9.183-21.947c-6.887-6.061-14.509-1.102-21.488-4.224c-6.979-3.398-14.325-9.918-22.865-5.327c-8.54 4.684-9.459 16.805-10.285 32.783c-.735 11.479-11.203 30.671-5.602 41.231c8.081 16.346 29.11 14.142 43.435-2.938Z" transform="translate(10)" />
                <path fill={`url(#${id}15)`} d="M187.925 229.064c23.325-34.435 5.97-34.16.092-36.823c-5.877-2.755-12.03-8.173-18.916-4.408c-6.888 3.857-7.255 13.775-7.439 26.814c-.275 9.367-8.08 25.07-3.397 33.793c5.693 10.193 19.467-4.591 29.66-19.376" transform="translate(10)" />
                <path fill={`url(#${id}16)`} d="M47.06 234.023c-34.895-22.59-18.55-30.303-13.315-33.885c6.336-4.591 6.428-13.407 14.233-12.58c7.806.826 12.397 10.468 17.631 22.406c3.857 8.54 17.264 19.927 16.254 29.753c-1.285 11.57-19.743 3.948-34.803-5.694" transform="translate(10)" />
                <path fill="#000" d="M209.588 188.843c-2.755 4.776-13.958 12.306-21.396 10.285c-7.622-1.928-11.112-12.672-9.55-20.753c1.377-9.183 9.55-9.642 19.834-5.05c10.928 4.958 14.326 9.182 11.112 15.518" />
                <path fill={`url(#${id}17)`} d="M192.058 186.18c-1.745 3.306-9.091 8.54-14.234 7.163c-5.142-1.377-7.713-8.815-6.887-14.417c.735-6.336 6.244-6.704 13.223-3.581c7.53 3.49 9.918 6.428 7.898 10.835" transform="translate(10)" />
                <path fill={`url(#${id}18)`} stroke="#e68c3f" strokeWidth="3.75" d="M97.107 66.344c3.673-3.398 12.58-13.774 29.477-2.939c3.122 2.02 5.693 2.204 11.662 4.775c12.03 4.96 6.336 16.897-6.52 20.937c-5.51 1.745-10.468 8.449-20.386 7.806c-8.54-.46-10.744-6.06-15.978-9.091c-9.275-5.234-10.652-12.305-5.602-16.07c5.051-3.765 6.98-5.143 7.347-5.418Z" transform="translate(10)" />
                <path stroke="#e68c3f" strokeWidth="2.5" d="M148.43 75.986c-5.05.275-15.979 11.203-27.457 11.203s-18.366-10.652-20.11-10.652" />
                <path fill={`url(#${id}19)`} d="M102.8 65.426c1.837-1.653 7.622-6.153 15.244-1.562c1.653.919 3.306 1.929 5.693 3.306c4.867 2.847 2.48 6.98-3.398 9.55c-2.663 1.102-7.07 3.49-10.376 3.306c-3.673-.367-6.153-2.755-8.54-4.316c-4.5-2.938-4.224-5.418-2.112-7.346c1.56-1.47 3.305-2.847 3.49-2.938" transform="translate(10)" />
            </g>
        </svg>
    );
}

// SVG Logos "chrome"
function ChromeLogo({ label }: LogoProps) {
    return (
        <svg viewBox="0 0 256 256" aria-hidden="true" focusable="false" className={ICON_CLASS} data-device-icon={label}>
            <path fill="#fff" d="M128.003 199.216c39.335 0 71.221-31.888 71.221-71.223S167.338 56.77 128.003 56.77S56.78 88.658 56.78 127.993s31.887 71.223 71.222 71.223" />
            <path fill="#229342" d="M35.89 92.997Q27.92 79.192 17.154 64.02a127.98 127.98 0 0 0 110.857 191.981q17.671-24.785 23.996-35.74q12.148-21.042 31.423-60.251v-.015a63.993 63.993 0 0 1-110.857.017Q46.395 111.19 35.89 92.998" />
            <path fill="#fbc116" d="M128.008 255.996A127.97 127.97 0 0 0 256 127.997A128 128 0 0 0 238.837 64q-36.372-3.585-53.686-3.585q-19.632 0-57.152 3.585l-.014.01a63.99 63.99 0 0 1 55.444 31.987a63.99 63.99 0 0 1-.001 64.01z" />
            <path fill="#1a73e8" d="M128.003 178.677c27.984 0 50.669-22.685 50.669-50.67s-22.685-50.67-50.67-50.67c-27.983 0-50.669 22.686-50.669 50.67s22.686 50.67 50.67 50.67" />
            <path fill="#e33b2e" d="M128.003 64.004H238.84a127.973 127.973 0 0 0-221.685.015l55.419 95.99l.015.008a63.993 63.993 0 0 1 55.415-96.014z" />
        </svg>
    );
}

// SVG Logos "firefox"
function FirefoxLogo({ label }: LogoProps) {
    const id = useLogoId();
    return (
        <svg viewBox="0 0 256 265" aria-hidden="true" focusable="false" className={ICON_CLASS} data-device-icon={label}>
            <defs>
                <radialGradient id={`${id}0`} cx="-7907.187" cy="-8515.121" r="80.797" gradientTransform="translate(26367.938 28186.305)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset=".129" stopColor="#ffbd4f" />
                    <stop offset=".186" stopColor="#ffac31" />
                    <stop offset=".247" stopColor="#ff9d17" />
                    <stop offset=".283" stopColor="#ff980e" />
                    <stop offset=".403" stopColor="#ff563b" />
                    <stop offset=".467" stopColor="#ff3750" />
                    <stop offset=".71" stopColor="#f5156c" />
                    <stop offset=".782" stopColor="#eb0878" />
                    <stop offset=".86" stopColor="#e50080" />
                </radialGradient>
                <radialGradient id={`${id}1`} cx="-7936.711" cy="-8482.089" r="80.797" gradientTransform="translate(26367.938 28186.305)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset=".3" stopColor="#960e18" />
                    <stop offset=".351" stopColor="#b11927" stopOpacity=".74" />
                    <stop offset=".435" stopColor="#db293d" stopOpacity=".343" />
                    <stop offset=".497" stopColor="#f5334b" stopOpacity=".094" />
                    <stop offset=".53" stopColor="#ff3750" stopOpacity="0" />
                </radialGradient>
                <radialGradient id={`${id}2`} cx="-7926.97" cy="-8533.457" r="58.534" gradientTransform="translate(26367.938 28186.305)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset=".132" stopColor="#fff44f" />
                    <stop offset=".252" stopColor="#ffdc3e" />
                    <stop offset=".506" stopColor="#ff9d12" />
                    <stop offset=".526" stopColor="#ff980e" />
                </radialGradient>
                <radialGradient id={`${id}3`} cx="-7945.648" cy="-8460.984" r="38.471" gradientTransform="translate(26367.938 28186.305)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset=".353" stopColor="#3a8ee6" />
                    <stop offset=".472" stopColor="#5c79f0" />
                    <stop offset=".669" stopColor="#9059ff" />
                    <stop offset="1" stopColor="#c139e6" />
                </radialGradient>
                <radialGradient id={`${id}4`} cx="-7935.62" cy="-8491.546" r="20.397" gradientTransform="matrix(3.21411 -.77707 .90934 3.76302 33365.914 25904.014)" gradientUnits="userSpaceOnUse">
                    <stop offset=".206" stopColor="#9059ff" stopOpacity="0" />
                    <stop offset=".278" stopColor="#8c4ff3" stopOpacity=".064" />
                    <stop offset=".747" stopColor="#7716a8" stopOpacity=".45" />
                    <stop offset=".975" stopColor="#6e008b" stopOpacity=".6" />
                </radialGradient>
                <radialGradient id={`${id}5`} cx="-7937.731" cy="-8518.427" r="27.676" gradientTransform="translate(26367.938 28186.305)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset="0" stopColor="#ffe226" />
                    <stop offset=".121" stopColor="#ffdb27" />
                    <stop offset=".295" stopColor="#ffc82a" />
                    <stop offset=".502" stopColor="#ffa930" />
                    <stop offset=".732" stopColor="#ff7e37" />
                    <stop offset=".792" stopColor="#ff7139" />
                </radialGradient>
                <radialGradient id={`${id}6`} cx="-7915.977" cy="-8535.981" r="118.081" gradientTransform="translate(26367.938 28186.305)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset=".113" stopColor="#fff44f" />
                    <stop offset=".456" stopColor="#ff980e" />
                    <stop offset=".622" stopColor="#ff5634" />
                    <stop offset=".716" stopColor="#ff3647" />
                    <stop offset=".904" stopColor="#e31587" />
                </radialGradient>
                <radialGradient id={`${id}7`} cx="-7927.165" cy="-8522.859" r="86.499" gradientTransform="matrix(.3472 3.29017 -2.15928 .22816 -15491.597 28008.376)" gradientUnits="userSpaceOnUse">
                    <stop offset="0" stopColor="#fff44f" />
                    <stop offset=".06" stopColor="#ffe847" />
                    <stop offset=".168" stopColor="#ffc830" />
                    <stop offset=".304" stopColor="#ff980e" />
                    <stop offset=".356" stopColor="#ff8b16" />
                    <stop offset=".455" stopColor="#ff672a" />
                    <stop offset=".57" stopColor="#ff3647" />
                    <stop offset=".737" stopColor="#e31587" />
                </radialGradient>
                <radialGradient id={`${id}8`} cx="-7938.383" cy="-8508.176" r="73.72" gradientTransform="translate(26367.938 28186.305)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset=".137" stopColor="#fff44f" />
                    <stop offset=".48" stopColor="#ff980e" />
                    <stop offset=".592" stopColor="#ff5634" />
                    <stop offset=".655" stopColor="#ff3647" />
                    <stop offset=".904" stopColor="#e31587" />
                </radialGradient>
                <radialGradient id={`${id}9`} cx="-7918.923" cy="-8503.861" r="80.686" gradientTransform="translate(26367.938 28186.305)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset=".094" stopColor="#fff44f" />
                    <stop offset=".231" stopColor="#ffe141" />
                    <stop offset=".509" stopColor="#ffaf1e" />
                    <stop offset=".626" stopColor="#ff980e" />
                </radialGradient>
                <linearGradient id={`${id}10`} x1="70.786" x2="6.447" y1="12.393" y2="74.468" gradientTransform="translate(-2.999 -.01)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset=".048" stopColor="#fff44f" />
                    <stop offset=".111" stopColor="#ffe847" />
                    <stop offset=".225" stopColor="#ffc830" />
                    <stop offset=".368" stopColor="#ff980e" />
                    <stop offset=".401" stopColor="#ff8b16" />
                    <stop offset=".462" stopColor="#ff672a" />
                    <stop offset=".534" stopColor="#ff3647" />
                    <stop offset=".705" stopColor="#e31587" />
                </linearGradient>
                <linearGradient id={`${id}11`} x1="70.013" x2="15.267" y1="12.061" y2="66.806" gradientTransform="translate(-2.999 -.01)scale(3.3067)" gradientUnits="userSpaceOnUse">
                    <stop offset=".167" stopColor="#fff44f" stopOpacity=".8" />
                    <stop offset=".266" stopColor="#fff44f" stopOpacity=".634" />
                    <stop offset=".489" stopColor="#fff44f" stopOpacity=".217" />
                    <stop offset=".6" stopColor="#fff44f" stopOpacity="0" />
                </linearGradient>
            </defs>
            <path fill={`url(#${id}10)`} d="M248.033 88.713c-5.569-13.399-16.864-27.866-25.71-32.439a133.2 133.2 0 0 1 12.979 38.9l.023.215c-14.49-36.126-39.062-50.692-59.13-82.41a155 155 0 0 1-3.019-4.907a41 41 0 0 1-1.412-2.645a23.3 23.3 0 0 1-1.912-5.076a.33.33 0 0 0-.291-.331a.5.5 0 0 0-.241 0c-.016 0-.043.03-.063.037s-.063.036-.092.049l.049-.086c-32.19 18.849-43.113 53.741-44.118 71.194a64.1 64.1 0 0 0-35.269 13.593a38 38 0 0 0-3.307-2.506a59.4 59.4 0 0 1-.36-31.324a94.9 94.9 0 0 0-30.848 23.841h-.06c-5.079-6.438-4.722-27.667-4.431-32.102a23 23 0 0 0-4.279 2.272a93.4 93.4 0 0 0-12.526 10.73a112 112 0 0 0-11.98 14.375v.019v-.023A108.3 108.3 0 0 0 4.841 108.92l-.171.846a204 204 0 0 0-1.26 8.003c0 .096-.02.185-.03.281a122 122 0 0 0-2.08 17.667v.662c.086 98.661 106.944 160.23 192.344 110.825a128.17 128.17 0 0 0 62.12-89.153c.215-1.653.39-3.29.582-4.96a131.8 131.8 0 0 0-8.313-64.378M100.322 189.031c.599.288 1.161.599 1.776.873l.089.057a69 69 0 0 1-1.865-.93m135.013-93.612v-.123l.023.136z" />
            <path fill={`url(#${id}0)`} d="M248.033 88.713c-5.569-13.399-16.864-27.866-25.71-32.439a133.2 133.2 0 0 1 12.979 38.9v.122l.023.136a116.07 116.07 0 0 1-3.988 86.497c-14.688 31.516-50.242 63.819-105.894 62.248c-60.132-1.703-113.089-46.323-122.989-104.766c-1.802-9.216 0-13.888.906-21.378a95.4 95.4 0 0 0-2.06 17.684v.662c.086 98.661 106.944 160.23 192.344 110.825a128.17 128.17 0 0 0 62.12-89.153c.215-1.653.39-3.29.582-4.96a131.8 131.8 0 0 0-8.313-64.378" />
            <path fill={`url(#${id}1)`} d="M248.033 88.713c-5.569-13.399-16.864-27.866-25.71-32.439a133.2 133.2 0 0 1 12.979 38.9v.122l.023.136a116.07 116.07 0 0 1-3.988 86.497c-14.688 31.516-50.242 63.819-105.894 62.248c-60.132-1.703-113.089-46.323-122.989-104.766c-1.802-9.216 0-13.888.906-21.378a95.4 95.4 0 0 0-2.06 17.684v.662c.086 98.661 106.944 160.23 192.344 110.825a128.17 128.17 0 0 0 62.12-89.153c.215-1.653.39-3.29.582-4.96a131.8 131.8 0 0 0-8.313-64.378" />
            <path fill={`url(#${id}2)`} d="M185.754 103.778c.278.195.536.39.797.585a69.8 69.8 0 0 0-11.904-15.525C134.815 48.999 164.208 2.457 169.165.093l.049-.073c-32.19 18.849-43.113 53.741-44.118 71.194c1.495-.103 2.976-.229 4.504-.229a64.68 64.68 0 0 1 56.154 32.793" />
            <path fill={`url(#${id}3)`} d="M129.683 111.734c-.212 3.188-11.475 14.182-15.413 14.182c-36.443 0-42.359 22.046-42.359 22.046c1.614 18.564 14.55 33.854 30.187 41.942c.714.371 1.439.705 2.163 1.032a71 71 0 0 0 3.763 1.541a57 57 0 0 0 16.675 3.217c63.876 2.996 76.25-76.384 30.154-99.419a44.24 44.24 0 0 1 30.901 7.503A64.68 64.68 0 0 0 129.6 70.985c-1.521 0-3.009.126-4.504.229a64.1 64.1 0 0 0-35.269 13.593c1.954 1.654 4.16 3.863 8.806 8.442c8.696 8.568 31 17.443 31.05 18.485" />
            <path fill={`url(#${id}4)`} d="M129.683 111.734c-.212 3.188-11.475 14.182-15.413 14.182c-36.443 0-42.359 22.046-42.359 22.046c1.614 18.564 14.55 33.854 30.187 41.942c.714.371 1.439.705 2.163 1.032a71 71 0 0 0 3.763 1.541a57 57 0 0 0 16.675 3.217c63.876 2.996 76.25-76.384 30.154-99.419a44.24 44.24 0 0 1 30.901 7.503A64.68 64.68 0 0 0 129.6 70.985c-1.521 0-3.009.126-4.504.229a64.1 64.1 0 0 0-35.269 13.593c1.954 1.654 4.16 3.863 8.806 8.442c8.696 8.568 31 17.443 31.05 18.485" />
            <path fill={`url(#${id}5)`} d="M83.852 80.545a82 82 0 0 1 2.645 1.756a59.4 59.4 0 0 1-.36-31.324a94.9 94.9 0 0 0-30.849 23.841c.625-.017 19.216-.351 28.564 5.727" />
            <path fill={`url(#${id}6)`} d="M2.471 139.411c9.89 58.443 62.857 103.063 122.989 104.766c55.652 1.574 91.205-30.732 105.894-62.248a116.07 116.07 0 0 0 3.988-86.497v-.122c0-.096-.02-.153 0-.123l.023.215c4.547 29.684-10.552 58.443-34.155 77.889l-.073.166c-45.989 37.455-90.002 22.598-98.91 16.533a65 65 0 0 1-1.865-.929c-26.814-12.817-37.891-37.247-35.517-58.198a32.91 32.91 0 0 1-30.359-19.096a48.34 48.34 0 0 1 47.117-1.891a63.82 63.82 0 0 0 48.119 1.891c-.049-1.042-22.353-9.92-31.05-18.484c-4.646-4.58-6.851-6.786-8.805-8.442a38 38 0 0 0-3.307-2.507c-.761-.519-1.617-1.081-2.645-1.756c-9.348-6.078-27.939-5.744-28.554-5.727h-.059c-5.079-6.438-4.722-27.667-4.431-32.101a23 23 0 0 0-4.279 2.271a93.4 93.4 0 0 0-12.526 10.73a112 112 0 0 0-12.03 14.342v.019v-.023A108.3 108.3 0 0 0 4.841 108.92c-.062.261-4.616 20.167-2.37 30.491" />
            <path fill={`url(#${id}7)`} d="M174.654 88.838a69.8 69.8 0 0 1 11.904 15.542a27 27 0 0 1 1.921 1.574c29.056 26.784 13.832 64.646 12.698 67.341c23.603-19.447 38.688-48.205 34.155-77.89c-14.497-36.142-39.069-50.708-59.137-82.426a155 155 0 0 1-3.019-4.907a41 41 0 0 1-1.412-2.645a23.3 23.3 0 0 1-1.912-5.076a.33.33 0 0 0-.291-.331a.5.5 0 0 0-.241 0c-.016 0-.043.03-.063.037s-.063.036-.092.049c-4.957 2.351-34.35 48.893 5.489 88.732" />
            <path fill={`url(#${id}8)`} d="M188.459 105.937a27 27 0 0 0-1.921-1.574c-.261-.195-.519-.39-.797-.585a44.24 44.24 0 0 0-30.901-7.503c46.095 23.048 33.728 102.415-30.154 99.419a57 57 0 0 1-16.675-3.217a67 67 0 0 1-3.763-1.541c-.725-.331-1.449-.661-2.163-1.032l.089.057c8.908 6.081 52.907 20.938 98.91-16.534l.073-.165c1.147-2.679 16.371-40.55-12.698-67.325" />
            <path fill={`url(#${id}9)`} d="M71.911 147.962s5.916-22.046 42.359-22.046c3.938 0 15.211-10.994 15.413-14.182a63.82 63.82 0 0 1-48.119-1.892a48.34 48.34 0 0 0-47.118 1.892a32.91 32.91 0 0 0 30.359 19.096c-2.374 20.955 8.703 45.385 35.517 58.198c.599.288 1.161.599 1.776.873c-15.65-8.085-28.573-23.375-30.187-41.939" />
            <path fill={`url(#${id}11)`} d="M248.033 88.713c-5.569-13.399-16.864-27.866-25.71-32.439a133.2 133.2 0 0 1 12.979 38.9l.023.215c-14.49-36.126-39.062-50.692-59.13-82.41a155 155 0 0 1-3.019-4.907a41 41 0 0 1-1.412-2.645a23.3 23.3 0 0 1-1.912-5.076a.33.33 0 0 0-.291-.331a.5.5 0 0 0-.241 0c-.016 0-.043.03-.063.037s-.063.036-.092.049l.049-.086c-32.19 18.849-43.113 53.741-44.118 71.194c1.495-.103 2.976-.229 4.504-.229a64.68 64.68 0 0 1 56.154 32.793a44.24 44.24 0 0 0-30.901-7.503c46.096 23.048 33.729 102.415-30.154 99.419a57 57 0 0 1-16.675-3.217a67 67 0 0 1-3.763-1.541c-.724-.331-1.449-.661-2.163-1.032l.089.057a69 69 0 0 1-1.865-.93c.599.288 1.161.599 1.776.873c-15.65-8.088-28.573-23.378-30.187-41.942c0 0 5.916-22.046 42.359-22.046c3.938 0 15.211-10.994 15.413-14.182c-.05-1.042-22.354-9.92-31.05-18.485c-4.646-4.579-6.852-6.785-8.806-8.442a38 38 0 0 0-3.307-2.506a59.4 59.4 0 0 1-.36-31.324a94.9 94.9 0 0 0-30.848 23.841h-.06c-5.079-6.438-4.722-27.667-4.431-32.102a23 23 0 0 0-4.279 2.272a93.4 93.4 0 0 0-12.526 10.73a112 112 0 0 0-11.98 14.375v.019v-.023A108.3 108.3 0 0 0 4.841 108.92l-.171.846c-.242 1.128-1.323 6.855-1.479 8.085c0 .093 0-.096 0 0A149 149 0 0 0 1.3 135.717v.662c.086 98.661 106.944 160.23 192.344 110.825a128.17 128.17 0 0 0 62.12-89.153c.215-1.653.39-3.29.582-4.96a131.8 131.8 0 0 0-8.313-64.378m-12.715 6.583l.024.136z" />
        </svg>
    );
}

// devicon "safari"
function SafariLogo({ label }: LogoProps) {
    const id = useLogoId();
    return (
        <svg viewBox="0 0 128 128" aria-hidden="true" focusable="false" className={ICON_CLASS} data-device-icon={label}>
            <linearGradient id={`${id}0`} x1="295.835" x2="295.835" y1="274.049" y2="272.933" gradientTransform="matrix(112 0 0 -112 -33069.5 30695)" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#19d7ff" />
                <stop offset="1" stopColor="#1e64f0" />
            </linearGradient>
            <circle cx="64" cy="64" r="62.5" fill={`url(#${id}0)`} />
            <path fill="#fff" d="M63.5 7.6v9.2h1V7.6Zm-3.902.26l-.996.08l.4 5l.996-.08zm8.804 0l-.4 5l.996.08l.4-5zm-13.709.554l-.986.172l1.6 9.101l.986-.173zm18.614 0l-1.6 9.1l.986.174l1.6-9.102zM49.883 9.47l-.965.261l1.299 4.801l.965-.261Zm28.234 0l-1.299 4.8l.965.262l1.299-4.8zm-32.846 1.363l-.943.336l3.102 8.7l.941-.337zm37.458 0l-3.1 8.7l.941.335l3.102-8.699zm4.62 1.852l-2.2 4.601l.902.43l2.201-4.6zm-46.695.007l-.908.416l2.1 4.6l.908-.414zm-4.32 2.26l-.867.498l4.6 8l.867-.498zm55.332 0l-4.6 8l.868.498l4.6-8zm-59.559 2.56l-.816.577l2.9 4.101l.817-.578zm63.786 0l-2.9 4.1l.816.578l2.9-4.101zm-67.61 2.968l-.765.644l5.9 7l.764-.644zm71.434 0l-5.899 7l.764.644l5.9-7zm-75.168 3.263l-.697.717l3.6 3.5l.696-.717zm-3.33 3.574l-.639.768l7.1 5.9l.64-.77zm85.562 0l-7.101 5.899l.64.77l7.1-5.901zM18.184 31.19l-.569.823l4.201 2.9l.569-.824zm91.632 0l-4.2 2.899l.568.824l4.2-2.9zM15.55 35.367l-.498.867l8 4.6l.498-.867zm96.902 0l-8 4.6l.498.867l8-4.6zm-99.14 4.28l-.422.906l4.5 2.1l.422-.907zm101.378 0l-4.5 2.1l.422.905l4.5-2.1zM11.375 44.13l-.35.937l8.6 3.202l.35-.938zm105.25 0l-8.6 3.201l.35.938l8.6-3.202zM9.828 48.816l-.256.967l4.9 1.301l.257-.967zm108.344 0l-4.9 1.301l.255.967l4.9-1.3zM8.688 53.607l-.174.985l9.1 1.601l.173-.986zm110.624 0l-9.1 1.6l.175.986l9.1-1.601zM8.05 58.402l-.098.996l5 .5l.098-.996zm111.902 0l-5 .5l.098.996l5-.5zM7.801 63.4v1H17v-1zM111 63.4v1h9.2v-1zm-98.049 4.403l-5 .5l.098.994l5-.5zm102.098 0l-.098.994l5 .5l.098-.994zm-97.436 3.705l-9.1 1.6l.175.984l9.1-1.6zm92.774 0l-.174.984l9.1 1.6l.173-.985zm-95.914 5.11l-4.9 1.298l.255.967l4.9-1.299zm99.054 0l-.256.966l4.9 1.299l.257-.967zm-93.902 2.814l-8.6 3.199l.35.937l8.6-3.199zm88.75 0l-.35.937l8.6 3.2l.35-.938zm-90.986 5.615l-4.5 2.1l.422.906l4.5-2.1zm93.222 0l-.422.906l4.5 2.1l.422-.907zm-87.56 1.92l-8 4.6l.498.867l8-4.6zm81.898 0l-.498.867l8 4.6l.498-.868zm-83.133 5.822l-4.2 2.9l.568.823l4.2-2.9zm84.368 0l-.569.822l4.201 2.9l.569-.822zm-78.504.926l-7.1 5.9l.639.77l7.101-5.9zm72.64 0l-.64.77l7.101 5.9l.639-.77zm-66.902 5.863l-5.9 7l.765.645l5.899-7zm61.164 0l-.764.645l5.899 7l.765-.645zm5.967.164l-.697.717l3.6 3.5l.696-.717zm-60.48 4.606l-4.6 7.9l.863.504l4.6-7.9zm47.863 0l-.864.504l4.6 7.9l.863-.504zm-53.74 1.164l-2.901 4.1l.816.577l2.9-4.101zm59.617 0l-.817.576l2.9 4.101l.817-.578zm-46.38 2.32l-3.1 8.7l.942.335l3.1-8.699zm33.141 0l-.941.336l3.1 8.7l.943-.337zm-25.263 2.182l-1.6 9.1l.986.173l1.6-9.1zm17.386 0l-.986.174l1.6 9.1l.986-.175zm-30.742.066l-2.201 4.5l.898.44l2.202-4.5zm44.098 0l-.899.44l2.202 4.5l.898-.44Zm-22.549.82v9.2h1v-9.2zm-13.283 2.272l-1.301 4.9l.967.256l1.3-4.9zm27.566 0l-.967.256l1.301 4.9l.967-.256zm-18.781 1.687l-.4 5l.996.08l.4-5zm9.996 0l-.996.08l.4 5l.996-.08z" color="#000" />
            <path fill="red" d="m106.7 21l-48 37.7l5.2 5.2z" />
            <path fill="#d01414" d="m63.9 63.9l6 6L106.7 21z" />
            <path fill="#fff" d="m58.7 58.7l-37.7 48l42.9-42.8z" />
            <path fill="#acacac" d="m21 106.7l48.9-36.8l-6-6z" />
        </svg>
    );
}

// SVG Logos "microsoft-edge"
function EdgeLogo({ label }: LogoProps) {
    const id = useLogoId();
    return (
        <svg viewBox="0 0 256 256" aria-hidden="true" focusable="false" className={ICON_CLASS} data-device-icon={label}>
            <defs>
                <radialGradient id={`${id}0`} cx="161.83" cy="788.401" r="95.38" gradientTransform="matrix(.9999 0 0 .9498 -4.622 -570.387)" gradientUnits="userSpaceOnUse">
                    <stop offset=".72" stopOpacity="0" />
                    <stop offset=".95" stopOpacity=".53" />
                    <stop offset="1" />
                </radialGradient>
                <radialGradient id={`${id}1`} cx="-773.636" cy="746.715" r="143.24" gradientTransform="matrix(.15 -.9898 .8 .12 -410.718 -656.341)" gradientUnits="userSpaceOnUse">
                    <stop offset=".76" stopOpacity="0" />
                    <stop offset=".95" stopOpacity=".5" />
                    <stop offset="1" />
                </radialGradient>
                <radialGradient id={`${id}2`} cx="230.593" cy="-106.038" r="202.43" gradientTransform="matrix(-.04 .9998 -2.1299 -.07998 -190.775 -191.635)" gradientUnits="userSpaceOnUse">
                    <stop offset="0" stopColor="#35c1f1" />
                    <stop offset=".11" stopColor="#34c1ed" />
                    <stop offset=".23" stopColor="#2fc2df" />
                    <stop offset=".31" stopColor="#2bc3d2" />
                    <stop offset=".67" stopColor="#36c752" />
                </radialGradient>
                <radialGradient id={`${id}3`} cx="536.357" cy="-117.703" r="97.34" gradientTransform="matrix(.28 .9598 -.78 .23 -1.928 -410.318)" gradientUnits="userSpaceOnUse">
                    <stop offset="0" stopColor="#66eb6e" />
                    <stop offset="1" stopColor="#66eb6e" stopOpacity="0" />
                </radialGradient>
                <linearGradient id={`${id}4`} x1="63.334" x2="241.617" y1="757.83" y2="757.83" gradientTransform="translate(-4.63 -580.81)" gradientUnits="userSpaceOnUse">
                    <stop offset="0" stopColor="#0c59a4" />
                    <stop offset="1" stopColor="#114a8b" />
                </linearGradient>
                <linearGradient id={`${id}5`} x1="157.401" x2="46.028" y1="680.556" y2="801.868" gradientTransform="translate(-4.63 -580.81)" gradientUnits="userSpaceOnUse">
                    <stop offset="0" stopColor="#1b9de2" />
                    <stop offset=".16" stopColor="#1595df" />
                    <stop offset=".67" stopColor="#0680d7" />
                    <stop offset="1" stopColor="#0078d4" />
                </linearGradient>
            </defs>
            <path fill={`url(#${id}4)`} d="M231 190.5c-3.4 1.8-6.9 3.4-10.5 4.7c-11.5 4.3-23.6 6.5-35.9 6.5c-47.3 0-88.5-32.5-88.5-74.3c.1-11.4 6.4-21.9 16.4-27.3c-42.8 1.8-53.8 46.4-53.8 72.5c0 73.9 68.1 81.4 82.8 81.4c7.9 0 19.8-2.3 27-4.6l1.3-.4c27.6-9.5 51-28.1 66.6-52.8c1.2-1.9.6-4.3-1.2-5.5c-1.3-.8-2.9-.9-4.2-.2" />
            <path fill={`url(#${id}0)`} d="M231 190.5c-3.4 1.8-6.9 3.4-10.5 4.7c-11.5 4.3-23.6 6.5-35.9 6.5c-47.3 0-88.5-32.5-88.5-74.3c.1-11.4 6.4-21.9 16.4-27.3c-42.8 1.8-53.8 46.4-53.8 72.5c0 73.9 68.1 81.4 82.8 81.4c7.9 0 19.8-2.3 27-4.6l1.3-.4c27.6-9.5 51-28.1 66.6-52.8c1.2-1.9.6-4.3-1.2-5.5c-1.3-.8-2.9-.9-4.2-.2" opacity=".35" />
            <path fill={`url(#${id}5)`} d="M105.7 241.4c-8.9-5.5-16.6-12.8-22.7-21.3c-26.3-36-18.4-86.5 17.6-112.8c3.8-2.7 7.7-5.2 11.9-7.2c3.1-1.5 8.4-4.1 15.5-4c10.1.1 19.6 4.9 25.7 13c4 5.4 6.3 11.9 6.4 18.7c0-.2 24.5-79.6-80-79.6c-43.9 0-80 41.7-80 78.2c-.2 19.3 4 38.5 12.1 56c27.6 58.8 94.8 87.6 156.4 67.1c-21.1 6.6-44.1 3.7-62.9-8.1" />
            <path fill={`url(#${id}1)`} d="M105.7 241.4c-8.9-5.5-16.6-12.8-22.7-21.3c-26.3-36-18.4-86.5 17.6-112.8c3.8-2.7 7.7-5.2 11.9-7.2c3.1-1.5 8.4-4.1 15.5-4c10.1.1 19.6 4.9 25.7 13c4 5.4 6.3 11.9 6.4 18.7c0-.2 24.5-79.6-80-79.6c-43.9 0-80 41.7-80 78.2c-.2 19.3 4 38.5 12.1 56c27.6 58.8 94.8 87.6 156.4 67.1c-21.1 6.6-44.1 3.7-62.9-8.1" opacity=".41" />
            <path fill={`url(#${id}2)`} d="M152.3 148.9c-.8 1-3.3 2.5-3.3 5.7c0 2.6 1.7 5.1 4.7 7.2c14.4 10 41.5 8.7 41.6 8.7c10.7 0 21.1-2.9 30.3-8.3c18.8-11 30.4-31.1 30.4-52.9c.3-22.4-8-37.3-11.3-43.9C223.5 23.9 177.7 0 128 0C58 0 1 56.2 0 126.2c.5-36.5 36.8-66 80-66c3.5 0 23.5.3 42 10.1c16.3 8.6 24.9 18.9 30.8 29.2c6.2 10.7 7.3 24.1 7.3 29.5c0 5.3-2.7 13.3-7.8 19.9" />
            <path fill={`url(#${id}3)`} d="M152.3 148.9c-.8 1-3.3 2.5-3.3 5.7c0 2.6 1.7 5.1 4.7 7.2c14.4 10 41.5 8.7 41.6 8.7c10.7 0 21.1-2.9 30.3-8.3c18.8-11 30.4-31.1 30.4-52.9c.3-22.4-8-37.3-11.3-43.9C223.5 23.9 177.7 0 128 0C58 0 1 56.2 0 126.2c.5-36.5 36.8-66 80-66c3.5 0 23.5.3 42 10.1c16.3 8.6 24.9 18.9 30.8 29.2c6.2 10.7 7.3 24.1 7.3 29.5c0 5.3-2.7 13.3-7.8 19.9" />
        </svg>
    );
}

// Simple Icons "apple" - one colour by design: the colour of the text.
function AppleLogo({ label }: LogoProps) {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" className={ICON_CLASS} data-device-icon={label}>
            <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
        </svg>
    );
}

// A plain switch on the word: an unexpected value - whatever it is - falls
// through to the neutral icon.
export function OsIcon({ os }: { os: string }) {
    switch (os) {
        case "Windows": return <WindowsLogo label={os} />;
        case "macOS":
        case "iOS":     return <AppleLogo label={os} />;
        case "Linux":   return <LinuxLogo label={os} />;
        case "Android": return <AndroidLogo label={os} />;
        default:        return <Monitor aria-hidden="true" focusable="false" className={NEUTRAL_CLASS} data-device-icon="neutral-os" />;
    }
}

export function BrowserIcon({ browser }: { browser: string }) {
    switch (browser) {
        case "Chrome":  return <ChromeLogo label={browser} />;
        case "Firefox": return <FirefoxLogo label={browser} />;
        case "Safari":  return <SafariLogo label={browser} />;
        case "Edge":    return <EdgeLogo label={browser} />;
        default:        return <Globe aria-hidden="true" focusable="false" className={NEUTRAL_CLASS} data-device-icon="neutral-browser" />;
    }
}
